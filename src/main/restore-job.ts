/**
 * 远端恢复任务编排（主进程）。
 *
 * 读远端清单与执行恢复都走当前远端（WebDAV 或文件夹）；同一时刻只允许一个恢复任务。
 * 清单缓存在内存中，界面选完游戏后再执行，避免每次点击都重新遍历远端。
 */

import { BrowserWindow } from 'electron'
import { AppError } from '@shared/errors'
import { IPC_EVENTS } from '@shared/ipc'
import type {
  RemoteCatalogDto,
  RestoreStatusDto,
  RestoreSummaryDto
} from '@shared/types'
import { inspectRestoreRecords, listRemoteRecords, restoreAssets } from '@core/sync/restore'
import type { ListRemoteRecordsResult, RemoteRecordEntry } from '@core/sync/restore'
import { getAppContext } from './app-context'
import { ensureLibraryRoot, openRemote } from './sync-job'

let restoreJob: { cancelRequested: boolean } | null = null
let restoreStatus: RestoreStatusDto = idleRestoreStatus()
const catalogs = new Map<string, { libraryId: string; records: RemoteRecordEntry[]; versions: ListRemoteRecordsResult['versions'] }>()
let lastRemoteId: string | undefined

function idleRestoreStatus(): RestoreStatusDto {
  return {
    running: false,
    phase: null,
    processed: 0,
    total: null,
    restored: 0,
    skipped: 0,
    failed: 0,
    currentFile: null,
    startedAt: null,
    finishedAt: null,
    errorCode: null,
    errorMessage: null
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(channel, payload)
    }
  }
}

export function getRestoreStatus(): RestoreStatusDto {
  return restoreStatus
}

export function cancelRestore(): RestoreStatusDto {
  if (restoreJob) {
    restoreJob.cancelRequested = true
  }
  return restoreStatus
}

/** 读取远端记录清单并汇总成按游戏的恢复计划。 */
export async function scanRemoteCatalog(remoteId?: string): Promise<RemoteCatalogDto> {
  if (restoreJob) throw new AppError('JOB_RUNNING', '已有取回任务在执行')
  const job = { cancelRequested: false }
  restoreJob = job

  restoreStatus = {
    ...idleRestoreStatus(),
    running: true,
    phase: 'scanning',
    startedAt: new Date().toISOString()
  }
  broadcast(IPC_EVENTS.restoreProgress, restoreStatus)

  try {
    const { database } = getAppContext()
    const remote = await openRemote(remoteId)
    const previous = catalogs.get(remote.remoteId)
    catalogs.delete(remote.remoteId)
    const previousVersions = remote.kind !== 'webdav' ? undefined
      : previous?.libraryId === remote.libraryId ? previous.versions : new Map()
    const result = await listRemoteRecords(remote.store, remote.libraryId, {
      previousVersions,
      shouldCancel: () => job.cancelRequested,
      onProgress: (scanned, valid) => {
        restoreStatus = {
          ...restoreStatus,
          processed: scanned,
          total: null,
          restored: valid
        }
        broadcast(IPC_EVENTS.restoreProgress, restoreStatus)
      }
    })

    if (job.cancelRequested) throw new AppError('JOB_CANCELLED', '已停止读取备份清单')
    const { games } = await inspectRestoreRecords(database.db, result.records)
    if (job.cancelRequested) throw new AppError('JOB_CANCELLED', '已停止读取备份清单')
    catalogs.set(remote.remoteId, { libraryId: remote.libraryId, records: result.records, versions: result.versions })
    lastRemoteId = remote.remoteId

    restoreStatus = {
      ...idleRestoreStatus(),
      processed: result.records.length,
      total: result.records.length,
      finishedAt: new Date().toISOString()
    }
    broadcast(IPC_EVENTS.restoreProgress, restoreStatus)

    return {
      remoteId: remote.remoteId,
      libraryId: remote.libraryId,
      records: result.records.length,
      invalidRecords: result.invalidRecords,
      games,
      errors: result.errors
    }
  } catch (error) {
    const code = error instanceof AppError ? error.code : 'APP_INTERNAL'
    restoreStatus = {
      ...restoreStatus,
      running: false,
      finishedAt: new Date().toISOString(),
      errorCode: code === 'JOB_CANCELLED' ? null : code,
      errorMessage: code === 'JOB_CANCELLED' ? null : error instanceof Error ? error.message : String(error)
    }
    broadcast(IPC_EVENTS.restoreProgress, restoreStatus)
    throw error
  } finally {
    restoreJob = null
  }
}

export async function runRestore(input: { remoteId?: string; gameKeys?: readonly string[]; autoLimit?: number }): Promise<RestoreSummaryDto> {
  if (restoreJob) {
    throw new AppError('JOB_RUNNING', '已有恢复任务在执行')
  }
  const remoteId = input.remoteId ?? lastRemoteId
  const catalog = remoteId && catalogs.get(remoteId)
  if (!catalog) throw new AppError('IPC_INVALID_INPUT', '请先读取此地址的备份清单')
  const startedAt = new Date().toISOString()
  const job = { cancelRequested: false }
  restoreJob = job

  restoreStatus = {
    ...idleRestoreStatus(),
    running: true,
    phase: 'restoring',
    total: null,
    startedAt
  }
  broadcast(IPC_EVENTS.restoreProgress, restoreStatus)

  try {
    const remote = await openRemote(remoteId)
    if (remote.libraryId !== catalog.libraryId) {
      throw new AppError('IPC_INVALID_INPUT', '备份地址已变更，请重新读取清单')
    }
    const { database } = getAppContext()
    const selected = new Set(input.gameKeys)
    const records = selected.size ? catalog.records.filter((record) => selected.has(record.gameKey)) : catalog.records
    const { missing } = await inspectRestoreRecords(database.db, records)
    if (input.autoLimit !== undefined && missing.length > input.autoLimit) {
      throw new AppError('IPC_INVALID_INPUT', `本机状态已变化，有 ${missing.length} 张待取回，请在「从备份取回」中选择`)
    }
    const result = await restoreAssets(database.db, {
      libraryRoot: ensureLibraryRoot(),
      remoteId: remote.remoteId,
      libraryId: remote.libraryId,
      client: remote.store,
      records: missing,
      onProgress: (progress) => {
        restoreStatus = {
          running: true,
          phase: 'restoring',
          processed: progress.processed,
          total: progress.total,
          restored: progress.restored,
          skipped: progress.skipped,
          failed: progress.failed,
          currentFile: progress.currentFile,
          startedAt,
          finishedAt: null,
          errorCode: null,
          errorMessage: null
        }
        broadcast(IPC_EVENTS.restoreProgress, restoreStatus)
      },
      shouldCancel: () => job.cancelRequested
    })

    restoreStatus = {
      ...restoreStatus,
      running: false,
      processed: result.restored + result.skipped + result.failed,
      finishedAt: new Date().toISOString(),
      restored: result.restored,
      skipped: result.skipped,
      failed: result.failed,
      errorCode: result.abortedByAuth ? 'DAV_AUTH' : null,
      errorMessage: result.abortedByAuth ? '远端拒绝认证，恢复已停止' : null
    }
    broadcast(IPC_EVENTS.restoreProgress, restoreStatus)

    return {
      total: result.total,
      restored: result.restored,
      skipped: result.skipped,
      failed: result.failed,
      cancelled: result.cancelled,
      abortedByAuth: result.abortedByAuth,
      durationMs: result.durationMs,
      failures: result.failures
    }
  } catch (error) {
    const code = error instanceof AppError ? error.code : 'APP_INTERNAL'
    const message = error instanceof Error ? error.message : String(error)
    restoreStatus = {
      ...restoreStatus,
      running: false,
      finishedAt: new Date().toISOString(),
      errorCode: code,
      errorMessage: message
    }
    broadcast(IPC_EVENTS.restoreProgress, restoreStatus)
    throw error
  } finally {
    restoreJob = null
  }
}
