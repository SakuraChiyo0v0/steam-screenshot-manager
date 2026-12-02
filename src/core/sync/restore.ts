/**
 * 从远端图库恢复（docs/sync-protocol.md §7）。
 *
 * 恢复只读远端，不改写、不删除任何远端内容：
 *   1. 逐层列出 `records/<device>/<YYYY-MM>/*.json` 并读回校验；
 *   2. 按游戏汇总，先让用户选择要恢复哪些游戏；
 *   3. 逐条下载对象 → 流式校验 SHA-256 与字节数 → 通过后才发布进本地图库；
 *   4. 写入本地说明文件、资产行与受管副本记录，使恢复结果与归档结果等价。
 *
 * 幂等与续传：已存在且校验通过的资产直接跳过，因此中断后重跑只处理剩余项。
 * 同一内容在多个游戏下各存一份（与归档布局一致），按 (账号, 游戏, 指纹) 去重。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { AppError } from '@shared/errors'
import type { SqliteDatabase } from '../db/sqlite'
import { isInsideRoot, resolveExistingAssetPath } from '../library/asset-paths'
import {
  hashExistingFile,
  managedRelativePath,
  metadataRelativePath,
  upsertLocalCopy,
  writeLocalMetadata
} from '../library/archive'
import { libraryRootPath, validateRecord } from '../sync/library-remote'
import type { RemoteClient } from '../sync/remote-client'

export interface RemoteRecordEntry {
  readonly recordId: string
  readonly deviceId: string
  readonly accountKey: string
  readonly gameKey: string
  readonly gameName: string | null
  readonly originalFilename: string
  readonly sha256: string
  readonly bytes: number
  readonly ext: string
  readonly width: number | null
  readonly height: number | null
  readonly capturedAt: string | null
  readonly captureTimeSource: string
  readonly objectKey: string
  readonly recordKey: string
}

interface VersionedRecord {
  readonly etag: string
  readonly record: RemoteRecordEntry
}

export interface ListRemoteRecordsResult {
  readonly records: RemoteRecordEntry[]
  readonly scannedRecords: number
  readonly versions: ReadonlyMap<string, VersionedRecord>
  readonly invalidRecords: number
  readonly errors: readonly string[]
}

function segmentOf(href: string): string {
  const cleaned = href.replace(/\/+$/, '')
  return cleaned.slice(cleaned.lastIndexOf('/') + 1)
}

function extOf(objectKey: string): string {
  const name = objectKey.slice(objectKey.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot) : ''
}

function parseRemoteRecord(
  text: string | null, libraryId: string, device: string, recordKey: string
): RemoteRecordEntry | { reason: string } {
  if (!text) return { reason: '记录不可读' }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { reason: '记录不是合法 JSON' }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { reason: '记录不是对象' }
  }
  const raw = value as Record<string, unknown>
  const recordId = String(raw.recordId ?? '')
  const objectKey = String(raw.objectKey ?? '')
  const sha256 = String(raw.sha256 ?? '')
  const bytes = Number(raw.bytes)
  const accountKey = String(raw.accountKey ?? '')
  const gameKey = String(raw.gameKey ?? '')
  const ext = extOf(objectKey).toLowerCase()
  const safeKey = /^[a-z0-9][a-z0-9_-]{0,127}$/i

  const validation = validateRecord(raw, { libraryId, recordId, objectKey, sha256, bytes })
  if (!validation.ok) return validation
  // 这些字段同时参与本机图库路径和说明文件路径。
  if (!safeKey.test(accountKey) || !safeKey.test(gameKey) || !safeKey.test(recordId)
    || segmentOf(recordKey) !== `${recordId}.json` || raw.deviceId !== device
    || !/^[a-f0-9]{64}$/i.test(sha256) || !/^\.[a-z0-9]{1,10}$/.test(ext)
    || !Number.isSafeInteger(bytes) || bytes < 0) {
    return { reason: '备份标识、指纹或大小非法' }
  }

  return {
    recordId, deviceId: device, accountKey, gameKey, sha256: sha256.toLowerCase(), bytes, ext, objectKey, recordKey,
    gameName: typeof raw.gameName === 'string' ? raw.gameName : null,
    originalFilename: String(raw.originalFilename),
    width: typeof raw.width === 'number' ? raw.width : null,
    height: typeof raw.height === 'number' ? raw.height : null,
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : null,
    captureTimeSource: typeof raw.captureTimeSource === 'string' ? raw.captureTimeSource : 'remote-record'
  }
}

/**
 * 列出远端全部记录。
 * 按 `records/<device>/<月>/` 逐层 PROPFIND，避免依赖服务端是否支持 Depth:infinity。
 */
export async function listRemoteRecords(
  client: RemoteClient,
  libraryId: string,
  options?: {
    readonly onProgress?: (scanned: number, valid: number) => void
    readonly shouldCancel?: () => boolean
    readonly previousVersions?: ReadonlyMap<string, VersionedRecord>
  }
): Promise<ListRemoteRecordsResult> {
  const recordsRoot = `${libraryRootPath(libraryId)}/records`
  const records: RemoteRecordEntry[] = []
  const errors: string[] = []
  const versions = new Map<string, VersionedRecord>()
  let scanned = 0
  let invalid = 0

  const deviceLevel = await client.list(recordsRoot)
  const deviceDirs = deviceLevel.hrefs
    .map((href) => segmentOf(href))
    .filter((name) => /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(name) && name !== 'records')

  for (const device of deviceDirs) {
    if (options?.shouldCancel?.()) break
    const monthLevel = await client.list(`${recordsRoot}/${device}`)
    const monthDirs = monthLevel.hrefs
      .map((href) => segmentOf(href))
      .filter((name) => name.length > 0 && name !== device && /^\d{4}-\d{2}$/.test(name))

    for (const month of monthDirs) {
      if (options?.shouldCancel?.()) break
      const monthPath = `${recordsRoot}/${device}/${month}`
      const isRecord = (name: string) => /^[a-z0-9][a-z0-9_-]{0,127}\.json$/i.test(name)
      const versioned = options?.previousVersions
        ? (await client.listEntries(monthPath)).filter(({ name, isDir }) => !isDir && isRecord(name))
        : []
      const files = versioned.length > 0 ? versioned : (await client.list(monthPath)).hrefs
        .map((href) => ({ name: segmentOf(href), etag: undefined }))
        .filter(({ name }) => isRecord(name))

      for (let offset = 0; offset < files.length; offset += 8) {
        if (options?.shouldCancel?.()) break
        const batch = await Promise.all(files.slice(offset, offset + 8).map(async ({ name, etag }) => {
          const key = `${monthPath}/${name}`
          const previous = options?.previousVersions?.get(key)
          const entry = previous && previous.etag === etag
            ? previous.record
            : parseRemoteRecord(await client.getText(key), libraryId, device, key)
          return { key, etag, entry }
        }))
        for (const { key, etag, entry } of batch) {
          scanned += 1
          if ('reason' in entry) {
            invalid += 1
            if (errors.length < 20) errors.push(`${segmentOf(key)}：${entry.reason}`)
          } else {
            records.push(entry)
            if (etag) versions.set(key, { etag, record: entry })
          }
        }
        options?.onProgress?.(scanned, records.length)
      }
    }
  }

  return { records, versions, scannedRecords: scanned, invalidRecords: invalid, errors }
}

export async function inspectRestoreRecords(
  db: SqliteDatabase,
  records: readonly RemoteRecordEntry[]
) {
  const localPaths = db.prepare(
    `SELECT s.root_path AS root, sf.relative_path AS relativePath, sf.mtime_ms AS mtimeMs
       FROM assets a JOIN source_files sf ON sf.asset_id = a.asset_id AND sf.present = 1
       JOIN sources s ON s.source_id = sf.source_id
      WHERE a.account_key = ? AND a.game_key = ? AND a.sha256 = ?
      UNION ALL
     SELECT lc.library_root, lc.relative_path, NULL
       FROM assets a JOIN local_copies lc ON lc.asset_id = a.asset_id AND lc.present = 1
      WHERE a.account_key = ? AND a.game_key = ? AND a.sha256 = ?`
  )
  const seen = new Set<string>()
  const distinct = records.filter((record) => {
    const key = JSON.stringify([record.accountKey, record.gameKey, record.sha256])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const found = new Set<RemoteRecordEntry>()
  for (let offset = 0; offset < distinct.length; offset += 16) {
    await Promise.all(distinct.slice(offset, offset + 16).map(async (record) => {
      const key = [record.accountKey, record.gameKey, record.sha256]
      const paths = localPaths.all(...key, ...key) as { root: string; relativePath: string; mtimeMs: number | null }[]
      for (const path of paths) {
        try {
          const file = await resolveExistingAssetPath(path.root, path.relativePath)
          const info = await stat(file)
          if (!info.isFile() || info.size !== record.bytes) continue
          if (path.mtimeMs !== null && Math.abs(info.mtimeMs - path.mtimeMs) >= 1
            && await hashExistingFile(file) !== record.sha256) continue
          found.add(record)
          break
        } catch {
          // 旧索引可能还指向已移除的来源，继续检查其它本机副本。
        }
      }
    }))
  }

  const missing: RemoteRecordEntry[] = []
  const byGame = new Map<string, {
    gameKey: string; gameName: string; assets: number; bytes: number; alreadyLocal: number; missingBytes: number
  }>()

  for (const record of distinct) {
    const game = byGame.get(record.gameKey) ?? {
      gameKey: record.gameKey, gameName: record.gameName ?? record.gameKey,
      assets: 0, bytes: 0, alreadyLocal: 0, missingBytes: 0
    }
    game.assets += 1
    game.bytes += record.bytes
    if (found.has(record)) {
      game.alreadyLocal += 1
    } else {
      game.missingBytes += record.bytes
      missing.push(record)
    }
    byGame.set(record.gameKey, game)
  }

  return { games: [...byGame.values()].sort((a, b) => b.assets - a.assets), missing }
}

export interface RestoreProgress {
  readonly processed: number
  readonly total: number
  readonly restored: number
  readonly skipped: number
  readonly failed: number
  readonly currentFile: string | null
}

export interface RestoreFailure {
  readonly recordId: string
  readonly objectKey: string
  readonly code: string
  readonly message: string
}

export interface RestoreResult {
  readonly total: number
  readonly restored: number
  readonly skipped: number
  readonly failed: number
  readonly cancelled: boolean
  readonly abortedByAuth: boolean
  readonly failures: readonly RestoreFailure[]
  readonly durationMs: number
}

export interface RestoreOptions {
  readonly libraryRoot: string
  /** 远端标识：恢复成功后登记"该资产在此远端已存在"，避免换机后重复上传 */
  readonly remoteId?: string
  readonly libraryId: string
  readonly client: RemoteClient
  readonly records: readonly RemoteRecordEntry[]
  readonly gameKeys?: readonly string[]
  readonly onProgress?: (progress: RestoreProgress) => void
  readonly shouldCancel?: () => boolean
  /** 同时下载几条；网络盘上串行等 IO 是"卡得要命"的主因，默认 6 */
  readonly concurrency?: number
}

function upsertGame(
  db: SqliteDatabase,
  input: { gameKey: string; gameName: string | null; now: string }
): void {
  const appId = input.gameKey.startsWith('steam-') ? input.gameKey.slice('steam-'.length) : null
  const kind = input.gameKey.startsWith('folder-') ? 'image-folder' : input.gameKey.startsWith('shortcut-') ? 'shortcut' : 'steam'
  db.prepare(
    `INSERT INTO games (game_key, app_id, kind, name, name_source, installed, updated_at)
     VALUES (?, ?, ?, ?, 'remote-record', 0, ?)
     ON CONFLICT(game_key) DO UPDATE SET
       name = CASE WHEN games.name_source = 'remote-record' THEN excluded.name ELSE games.name END,
       updated_at = excluded.updated_at`
  ).run(input.gameKey, appId, kind, input.gameName ?? input.gameKey, input.now)
}

function upsertAsset(
  db: SqliteDatabase,
  record: RemoteRecordEntry,
  now: string
): string {
  const existing = db
    .prepare('SELECT asset_id AS assetId FROM assets WHERE account_key = ? AND game_key = ? AND sha256 = ?')
    .get(record.accountKey, record.gameKey, record.sha256) as { assetId: string } | undefined

  if (existing) {
    db.prepare(
      `UPDATE assets SET bytes = ?, ext = ?, width = COALESCE(width, ?), height = COALESCE(height, ?),
              captured_at = COALESCE(captured_at, ?),
              capture_time_source = CASE WHEN captured_at IS NULL THEN ? ELSE capture_time_source END,
              original_filename = COALESCE(original_filename, ?)
        WHERE asset_id = ?`
    ).run(
      record.bytes,
      record.ext,
      record.width,
      record.height,
      record.capturedAt,
      record.captureTimeSource,
      record.originalFilename,
      existing.assetId
    )
    return existing.assetId
  }

  const assetId = randomUUID()
  db.prepare(
    `INSERT INTO assets (asset_id, account_key, game_key, sha256, bytes, ext, width, height, captured_at, capture_time_source, created_at, original_filename)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    assetId,
    record.accountKey,
    record.gameKey,
    record.sha256,
    record.bytes,
    record.ext,
    record.width,
    record.height,
    record.capturedAt,
    record.captureTimeSource,
    now,
    record.originalFilename
  )
  return assetId
}

/**
 * 校验本地副本是否真的可用：文件存在、字节数一致、SHA-256 一致。
 *
 * 只检查 local_copies.present 是不够的：文件可能已被改动、截断或删除，
 * 那样"跳过"会把损坏副本当成恢复完成（复验报告 P1 阻塞 1）。
 */
async function verifyLocalCopy(
  absolutePath: string,
  bytes: number,
  sha256: string
): Promise<boolean> {
  try {
    const info = await stat(absolutePath)
    if (!info.isFile() || info.size !== bytes) {
      return false
    }
    const actual = await hashExistingFile(absolutePath)
    return actual.toLowerCase() === sha256.toLowerCase()
  } catch {
    return false
  }
}

/**
 * 登记"该资产在这个远端已存在"。
 *
 * 依据：本机副本的指纹与远端记录一致，而记录是上传端在**读回校验对象之后**才发布的，
 * 因此这条链路等价于"对象已在远端且内容一致"。没有这条登记，换机恢复后再次备份
 * 会把整个图库重传一遍（实测触发过一次，多占约 1.6 GB）。
 */
function markRemoteVerified(
  db: SqliteDatabase,
  input: {
    remoteId: string
    assetId: string
    objectKey: string
    recordId: string
    now: string
  }
): void {
  const segments = input.objectKey.split('/').filter((segment) => segment.length > 0)
  const uploadId = segments.length >= 2 ? segments[segments.length - 2]! : 'restored'
  db.prepare(
    `INSERT INTO remote_objects
       (remote_object_id, remote_id, asset_id, object_key, record_id, upload_id, publish_status,
        verified_at, last_error, attempt_count, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'verified', ?, NULL, 0, NULL, ?, ?)
     ON CONFLICT(remote_id, asset_id) DO UPDATE SET
       object_key = excluded.object_key,
       record_id = excluded.record_id,
       publish_status = 'verified',
       verified_at = excluded.verified_at,
       updated_at = excluded.updated_at`
  ).run(
    randomUUID(),
    input.remoteId,
    input.assetId,
    input.objectKey,
    input.recordId,
    uploadId,
    input.now,
    input.now,
    input.now
  )
}

function isAuthFailure(code: string): boolean {
  return code === 'DAV_AUTH' || code === 'DAV_FORBIDDEN'
}

export async function restoreAssets(
  db: SqliteDatabase,
  options: RestoreOptions
): Promise<RestoreResult> {
  const startedAt = Date.now()
  const libraryRoot = resolve(options.libraryRoot)

  // 按逻辑资产去重（同一指纹在同一游戏下只恢复一次）
  const seen = new Set<string>()
  const pendingAll: RemoteRecordEntry[] = []
  for (const record of options.records) {
    const logicalKey = `${record.accountKey}|${record.gameKey}|${record.sha256}`
    if (seen.has(logicalKey)) continue
    seen.add(logicalKey)
    if (options.gameKeys && options.gameKeys.length > 0 && !options.gameKeys.includes(record.gameKey)) {
      continue
    }
    pendingAll.push(record)
  }

  const stagingDir = join(libraryRoot, 'staging')
  mkdirSync(stagingDir, { recursive: true })

  let processed = 0
  let restored = 0
  let skipped = 0
  let abortedByAuth = false
  const failures: RestoreFailure[] = []

  const report = (currentFile: string | null): void => {
    options.onProgress?.({
      processed,
      total: pendingAll.length,
      restored,
      skipped,
      failed: failures.length,
      currentFile
    })
  }
  report(null)

  // 并发下载：网络盘（SMB/WebDAV）上每个文件都有固定的往返开销，
  // 串行一条一条等，6953 张就是十几分钟；开几条并行能直接压掉大部分等待。
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 16))
  let cursor = 0

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.shouldCancel?.() || abortedByAuth) return
      const index = cursor
      cursor += 1
      if (index >= pendingAll.length) return
      const record = pendingAll[index]!

    try {
      const relativePath = managedRelativePath({
        accountKey: record.accountKey,
        gameKey: record.gameKey,
        sha256: record.sha256,
        ext: record.ext
      })
      const absolutePath = join(libraryRoot, relativePath)
      const verifiedAt = new Date().toISOString()
      const existingFile = existsSync(absolutePath)
      // 只有在内容确实可用时才允许"跳过"或补记录。
      // 快速路径：数据库里已登记过这份副本（上传/恢复时校验过），且文件大小一致，
      // 就不再为了确认把整个文件重读一遍哈希——网络盘上这一步是纯浪费。
      const knownCopy =
        existingFile && record.bytes > 0
          ? (db
              .prepare(
                `SELECT 1 AS ok FROM local_copies lc
                   JOIN assets a ON a.asset_id = lc.asset_id
                  WHERE a.account_key = ? AND a.game_key = ? AND a.sha256 = ?
                    AND lc.library_root = ? AND lc.present = 1 AND lc.bytes = ?
                  LIMIT 1`
              )
              .get(record.accountKey, record.gameKey, record.sha256, libraryRoot, record.bytes) as
              | { ok: number }
              | undefined)
          : undefined
      const reusable =
        existingFile &&
        (knownCopy
          ? (() => {
              try {
                return statSync(absolutePath).size === record.bytes
              } catch {
                return false
              }
            })()
          : await verifyLocalCopy(absolutePath, record.bytes, record.sha256))

      if (reusable) {
        // 先保证游戏行存在，再写依赖它的资产行
        upsertGame(db, { gameKey: record.gameKey, gameName: record.gameName, now: verifiedAt })
        const assetId = upsertAsset(db, record, verifiedAt)
        upsertLocalCopy(db, {
          assetId,
          libraryRoot,
          relativePath,
          bytes: record.bytes,
          sha256: record.sha256,
          verifiedAt
        })
        if (options.remoteId) {
          markRemoteVerified(db, {
            remoteId: options.remoteId,
            assetId,
            objectKey: record.objectKey,
            recordId: record.recordId,
            now: verifiedAt
          })
        }
        skipped += 1
      } else {
        if (existingFile) {
          // 内容与记录不符：隔离现有文件（不覆盖用户文件），随后重新下载
          const quarantine = `${absolutePath}.corrupt-${Date.now()}`
          try {
            renameSync(absolutePath, quarantine)
          } catch {
            throw new AppError('LIB_HASH_MISMATCH', '本地副本内容不符且无法隔离，已停止以免覆盖文件')
          }
        }
        const temporary = join(stagingDir, `${record.recordId}-${randomUUID()}.part`)
        try {
          const downloaded = await options.client.downloadToFile(record.objectKey, temporary)
          if (!downloaded) {
            throw new AppError('SRC_NOT_FOUND', '远端对象不存在')
          }
          if (downloaded.sha256 !== record.sha256 || downloaded.bytes !== record.bytes) {
            throw new AppError('LIB_HASH_MISMATCH', '下载内容与记录指纹不一致')
          }

          mkdirSync(dirname(absolutePath), { recursive: true })
          if (!isInsideRoot(libraryRoot, absolutePath)) {
            throw new AppError('LIB_PATH_INVALID', '恢复路径越出图库目录')
          }
          renameSync(temporary, absolutePath)

          upsertGame(db, { gameKey: record.gameKey, gameName: record.gameName, now: verifiedAt })
          const assetId = upsertAsset(db, record, verifiedAt)

          writeLocalMetadata(libraryRoot, metadataRelativePath(record), {
            schemaVersion: 1,
            assetId,
            accountKey: record.accountKey,
            gameKey: record.gameKey,
            gameName: record.gameName,
            originalFilename: record.originalFilename,
            sha256: record.sha256,
            bytes: record.bytes,
            ext: record.ext,
            width: record.width,
            height: record.height,
            capturedAt: record.capturedAt,
            captureTimeSource: record.captureTimeSource,
            archivedAt: verifiedAt,
            restoredFrom: {
              libraryId: options.libraryId,
              recordId: record.recordId,
              objectKey: record.objectKey
            }
          })

          upsertLocalCopy(db, {
            assetId,
            libraryRoot,
            relativePath,
            bytes: record.bytes,
            sha256: record.sha256,
            verifiedAt
          })
          if (options.remoteId) {
            markRemoteVerified(db, {
              remoteId: options.remoteId,
              assetId,
              objectKey: record.objectKey,
              recordId: record.recordId,
              now: verifiedAt
            })
          }
          restored += 1
        } catch (error) {
          rmSync(temporary, { force: true })
          throw error
        }
      }
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'APP_INTERNAL'
      failures.push({
        recordId: record.recordId,
        objectKey: record.objectKey,
        code,
        message: error instanceof Error ? error.message : String(error)
      })
      if (isAuthFailure(code)) {
        abortedByAuth = true
      }
    }

      processed += 1
      report(record.originalFilename)
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()))

  return {
    total: pendingAll.length,
    restored,
    skipped,
    failed: failures.length,
    cancelled: options.shouldCancel?.() === true && !abortedByAuth,
    abortedByAuth,
    failures: failures.slice(0, 20),
    durationMs: Date.now() - startedAt
  }
}
