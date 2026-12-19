/**
 * IPC 处理器注册。
 *
 * 每个通道都在这里做输入运行时校验，并返回统一的 { ok, data } / { ok, code, message } 结构。
 * 渲染层没有通用文件读写或命令执行通道，所有能力都必须显式列在这里。
 * 图库查询的结果不含任何文件系统路径，图片一律走 `ssm-asset` 协议。
 */

import { stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { validateImageFolder } from '@core/library/scan-image-folder'
import { app, BrowserWindow, dialog, ipcMain, net, shell } from 'electron'
import { AppError, ok, toErr } from '@shared/errors'
import { IPC_CHANNELS, IPC_EVENTS } from '@shared/ipc'
import type { ManagedGameCatalogDto } from '@shared/managed-games'
import { getSteamScreenshotTargets, previewSteamScreenshotRestore, runSteamScreenshotRestore, getSteamScreenshotState, cancelSteamScreenshotRestore, undoSteamScreenshotRestore, assertScreenshotRestoreIdle } from './steam-screenshot-job'
import { parseSteamScreenshotPreview, parseSteamScreenshotJob } from './payloads'
import type {
  AccountSummaryDto,
  AppInfo,
  ArchiveStatusDto,
  ArchiveSummaryDto,
  ExportStatusDto,
  ExportSummaryDto,
  ImportLibraryPayload,
  ImportLibrarySummaryDto,
  LibraryCopyStateDto,
  UpdateStateDto,
  PreviewStatsDto,
  SteamKeyStatusDto,
  CompleteNamesResultDto,
  JobSummaryDto,
  RemoteBrowseDto,
  RemoteTargetDto,
  SyncAllStatusDto,
  SyncSummaryDto,
  RemoteCatalogDto,
  RemoteConnectionDto,
  RemoteStateDto,
  RestoreStatusDto,
  RestoreSummaryDto,
  UploadStatusDto,
  UploadSummaryDto,
  DbHealth,
  DiscoveredRootDto,
  GalleryAssetDto,
  GalleryGameDto,
  GalleryPageDto,
  LibraryRootState,
  LibraryStatsDto,
  RegisteredSourceDto,
  ScanStatusDto,
  ScanSummaryDto,
  Settings
} from '@shared/types'
import { checkLibraryRoot } from '@core/settings/library-root'
import { isSettingsPatch, readSettings, writeSettings } from '@core/settings/settings-store'
import { discoverSteamRoots, inspectRoot, validateManualRoot } from '@core/steam/discovery'
import { accountKeyFor } from '@core/steam/scanner'
import {
  deleteSource,
  insertSource,
  listSources,
  type SourceRow
} from '@core/library/index-writer'
import {
  getAsset,
  libraryStats,
  listAccounts,
  listAssets,
  listGames,
} from '@core/library/queries'
import type { AssetSummary } from '@core/library/queries'
import { assetUrl, miniUrl, thumbnailUrl } from './asset-protocol'
import { importLibraryIndex } from '@core/library/import'
import type { SqliteDatabase } from '@core/db/sqlite'
import { cancelJob, listJobs } from './jobs'
import { cancelSyncAll, getSyncAllState, startSyncAll } from './sync-all'
import { getAppContext } from './app-context'
import { applyLoginItem } from './login-item'
import { rescheduleAutoCollect } from './auto-collect'
import { applyAutoCheckSetting, disabledUpdateState, getUpdater } from './updates'
import { previewStats, resolvePreviewCacheRoot } from '@core/library/previews'
import {
  deleteEncrypted,
  isEncryptionAvailable,
  loadEncrypted,
  saveEncrypted
} from '@core/settings/encrypted-store'
import {
  appNameCacheStats,
  completeGameNamesFromCache,
  fetchAppNames,
  saveAppNames,
  setGameAlias
} from '@core/steam/app-names'
import { previewQueueStats } from './preview-queue'
import {
  parseArchiveStart,
  parseAssetId,
  parseBrowseRemote,
  parseConnectRemote,
  parseExportStart,
  parseListAssets,
  parseListGames,
  parseRemoveSource,
  parseRestoreStart,
  parseScanStart,
  parseUploadStart
} from './payloads'
import {
  cancelRestore,
  getRestoreStatus,
  runRestore,
  scanRemoteCatalog,
} from './restore-job'
import {
  cancelUpload,
  browseRemote,
  connectRemote,
  removeRemoteTarget,
  remoteTargets,
  syncSummary,
  disconnectRemote,
  getRemoteState,
  getUploadStatus,
  runUpload,
} from './sync-job'
import {
  cancelArchive,
  cancelExport,
  getArchiveStatus,
  getExportStatus,
  getLibraryCopyState,
  reconcileNow,
  runArchive,
  runExport
} from './archive-job'
import { resolveProtectedRoots } from './paths'
import { cancelScan, getScanStatus, startScan } from './scan-job'
import {
  cancelSteamClip, cancelSteamClipExport, clearSteamClipsFolder, exportSteamClip, getSteamClipExportState,
  listSteamClips, pickSteamClips, prepareSteamClip
} from './steam-clip-job'
import { launchSteamGame, loadSteamGameLibrary, mergeManagedGames } from './steam-game-library'

function handle(channel: string, handler: (payload: unknown) => unknown): void {
  ipcMain.handle(channel, async (_event, payload: unknown) => {
    try {
      const protectedChannels: readonly string[] = [IPC_CHANNELS.scanStart, IPC_CHANNELS.archiveStart, IPC_CHANNELS.restoreStart, 'steam:restoreLoginUsers']
      if (protectedChannels.includes(channel)) assertScreenshotRestoreIdle()
      return ok(await handler(payload))
    } catch (error) {
      return toErr(error)
    }
  })
}

/** Steam Web API Key 的加密存储名。 */
const STEAM_API_KEY_NAME = 'steam-api-key'

/** 密钥状态：只回报"配没配"和缓存条数，密钥本身不回渲染层。 */
function steamKeyStatus(db: SqliteDatabase, dataDir: string): SteamKeyStatusDto {
  const apiKey = loadEncrypted(dataDir, STEAM_API_KEY_NAME)
  return {
    configured: Boolean(apiKey && apiKey.length > 0),
    storageAvailable: isEncryptionAvailable(),
    cachedNames: appNameCacheStats(db).count
  }
}

function toRegisteredSource(row: SourceRow): RegisteredSourceDto {
  const accounts = row.kind === 'image-folder' ? [] : inspectRoot(row.rootPath, 'manual').accounts
  return {
    sourceId: row.sourceId,
    rootPath: row.rootPath,
    kind: row.kind,
    accountKeys: accounts.map((account) => accountKeyFor(account.accountId)),
    lastScanAt: row.lastScanAt,
    lastScanStatus: row.lastScanStatus
  }
}

function currentSources(): RegisteredSourceDto[] {
  const { database } = getAppContext()
  return listSources(database.db).map(toRegisteredSource)
}

function readLibraryRootState(): LibraryRootState {
  const { database } = getAppContext()
  const settings = readSettings(database.db)
  return { root: settings.libraryRoot, selectedAt: null }
}

function toGalleryGame(row: {
  gameKey: string
  name: string
  kind: string
  installed: boolean
  assetCount: number
  bytes: number
  latestCapturedAt: string | null
  coverAssetId: string | null
  accounts: readonly string[]
}): GalleryGameDto {
  return {
    gameKey: row.gameKey,
    name: row.name,
    appKeyLabel: row.kind === 'image-folder' ? '截图文件夹' : row.gameKey,
    kind: row.kind,
    installed: row.installed,
    assetCount: row.assetCount,
    bytes: row.bytes,
    latestCapturedAt: row.latestCapturedAt,
    // 封面卡片只有约 350px 宽，走缩略图通道即可，避免为每张封面解码 4K 原图
    coverUrl: row.coverAssetId ? thumbnailUrl(row.coverAssetId) : null,
    accounts: row.accounts
  }
}

function toGalleryAsset(detail: AssetSummary): GalleryAssetDto {
  return {
    assetId: detail.assetId,
    gameKey: detail.gameKey,
    gameName: detail.gameName,
    accountKey: detail.accountKey,
    fileName: detail.fileName,
    bytes: detail.bytes,
    width: detail.width,
    height: detail.height,
    capturedAt: detail.capturedAt,
    captureTimeSource: detail.captureTimeSource as GalleryAssetDto['captureTimeSource'],
    available: detail.available,
    archived: detail.archived,
    originalFilename: detail.originalFilename,
    remoteVerified: detail.remoteVerified,
    imageUrl: assetUrl(detail.assetId),
    thumbnailUrl: thumbnailUrl(detail.assetId),
    miniUrl: miniUrl(detail.assetId)
  }
}

export function registerIpcHandlers(): void {
  handle(IPC_CHANNELS.steamLaunchGame, launchSteamGame)
  handle(IPC_CHANNELS.steamClipsList, listSteamClips)
  handle(IPC_CHANNELS.steamClipsPickFolder, pickSteamClips)
  handle(IPC_CHANNELS.steamClipsClearFolder, clearSteamClipsFolder)
  handle(IPC_CHANNELS.steamClipPrepare, prepareSteamClip)
  handle(IPC_CHANNELS.steamClipCancel, cancelSteamClip)
  handle(IPC_CHANNELS.steamClipExport, exportSteamClip)
  handle(IPC_CHANNELS.steamClipExportState, getSteamClipExportState)
  handle(IPC_CHANNELS.steamClipExportCancel, cancelSteamClipExport)
  handle(IPC_CHANNELS.steamScreenshotTargets, () => getSteamScreenshotTargets())
  handle(IPC_CHANNELS.steamScreenshotPreview, payload => previewSteamScreenshotRestore(parseSteamScreenshotPreview(payload)))
  handle(IPC_CHANNELS.steamScreenshotRun, payload => runSteamScreenshotRestore(parseSteamScreenshotJob(payload, 'planId')))
  handle(IPC_CHANNELS.steamScreenshotState, () => getSteamScreenshotState())
  handle(IPC_CHANNELS.steamScreenshotCancel, () => { cancelSteamScreenshotRestore(); return null })
  handle(IPC_CHANNELS.steamScreenshotUndo, async payload => { await undoSteamScreenshotRestore(parseSteamScreenshotJob(payload, 'jobId')); return null })
  /* ---------------- 应用与设置（工程基础阶段 既有） ---------------- */

  handle(IPC_CHANNELS.appGetInfo, (): AppInfo => {
    const context = getAppContext()
    const settings = readSettings(context.database.db)
    return {
      version: app.getVersion(),
      platform: process.platform,
      dataDir: context.paths.dataDir,
      deviceId: context.device.deviceId,
      sqliteDriver: context.database.driver,
      libraryRoot: settings.libraryRoot
    }
  })

  handle(IPC_CHANNELS.settingsGet, (): Settings => {
    const { database } = getAppContext()
    return readSettings(database.db)
  })

  handle(IPC_CHANNELS.settingsUpdate, (payload): Settings => {
    if (!isSettingsPatch(payload)) {
      throw new AppError('IPC_INVALID_INPUT', '设置项或类型不受支持')
    }
    const { database } = getAppContext()

    if (payload.libraryRoot !== undefined && payload.libraryRoot !== null) {
      const check = checkLibraryRoot({
        candidate: payload.libraryRoot,
        protectedRoots: resolveProtectedRoots(getAppContext().paths),
        sourceRoots: []
      })

      if (!check.ok) {
        throw new AppError('LIB_PATH_INVALID', check.reason)
      }
    }

    const next = writeSettings(database.db, payload)
    // 设置变化后同步运行状态：开机自启与自动收集排期
    if (payload.launchAtLogin !== undefined) {
      applyLoginItem(next.launchAtLogin)
    }
    if (payload.autoCollect !== undefined || payload.autoCollectIntervalMinutes !== undefined) {
      rescheduleAutoCollect()
    }
    if (payload.autoCheckUpdates !== undefined) {
      applyAutoCheckSetting(next.autoCheckUpdates)
    }
    return next
  })

  handle(IPC_CHANNELS.libraryPreviewStats, (): PreviewStatsDto => {
    const { database } = getAppContext()
    const settings = readSettings(database.db)
    const stats = previewStats(
      resolvePreviewCacheRoot({ libraryRoot: settings.libraryRoot ?? '', userDataRoot: app.getPath('userData') })
    )
    const queue = previewQueueStats()
    return { count: stats.count, bytes: stats.bytes, pending: queue.pending, generated: queue.generated }
  })

  /** 名称补全用到的密钥文件名（存在用户数据目录的加密目录下）。 */

  handle(IPC_CHANNELS.steamKeyStatus, (): SteamKeyStatusDto => {
    const { database, paths } = getAppContext()
    return steamKeyStatus(database.db, paths.dataDir)
  })

  handle(IPC_CHANNELS.steamSaveKey, (payload): SteamKeyStatusDto => {
    const { database, paths } = getAppContext()
    const apiKey = typeof payload === 'string' ? payload.trim() : ''
    if (apiKey.length === 0) {
      deleteEncrypted(paths.dataDir, STEAM_API_KEY_NAME)
    } else {
      saveEncrypted(paths.dataDir, STEAM_API_KEY_NAME, apiKey)
    }
    return steamKeyStatus(database.db, paths.dataDir)
  })

  handle(IPC_CHANNELS.steamCompleteNames, async (): Promise<CompleteNamesResultDto> => {
    const { database, paths } = getAppContext()
    const apiKey = loadEncrypted(paths.dataDir, STEAM_API_KEY_NAME)
    if (!apiKey) {
      return { fetched: 0, written: 0, updated: 0, pages: 0, exhausted: false, error: '还没有配置 Steam Web API Key' }
    }
    const now = new Date().toISOString()
    try {
      const result = await fetchAppNames({
        apiKey,
        fetcher: (url) => net.fetch(url)
      })
      const written = saveAppNames(database.db, result.entries, now)
      const updated = completeGameNamesFromCache(database.db, now)
      return {
        fetched: result.entries.length,
        written,
        updated,
        pages: result.pages,
        exhausted: result.exhausted,
        error: null
      }
    } catch (error) {
      return {
        fetched: 0,
        written: 0,
        updated: 0,
        pages: 0,
        exhausted: false,
        error: error instanceof Error ? error.message : '补全失败'
      }
    }
  })

  handle(IPC_CHANNELS.libraryRenameGame, (payload): GalleryGameDto[] => {
    const { database } = getAppContext()
    const input = payload as { gameKey?: unknown; name?: unknown } | undefined
    if (typeof input?.gameKey !== 'string' || typeof input?.name !== 'string') {
      throw new AppError('IPC_INVALID_INPUT', '重命名参数不合法')
    }
    setGameAlias(database.db, input.gameKey, input.name, new Date().toISOString())
    return listGames(database.db, {}).map(toGalleryGame)
  })

  /* ---------------- 应用更新 ---------------- */

  /** 更新源没接上（开发运行 / 工具模式）时返回 phase='disabled'，界面据此说明"当前形态不检查更新"。 */
  const currentUpdateState = (): UpdateStateDto => {
    const updater = getUpdater()
    return updater ? updater.getState() : disabledUpdateState()
  }

  handle(IPC_CHANNELS.updateStatus, currentUpdateState)

  handle(IPC_CHANNELS.updateCheck, async (): Promise<UpdateStateDto> => {
    const updater = getUpdater()
    if (!updater) throw new AppError('APP_INTERNAL', '当前运行方式不检查更新（请使用安装版）')
    return updater.check()
  })

  handle(IPC_CHANNELS.updateDownload, async (): Promise<UpdateStateDto> => {
    const updater = getUpdater()
    if (!updater) throw new AppError('APP_INTERNAL', '当前运行方式不下载更新（请使用安装版）')
    return updater.download()
  })

  handle(IPC_CHANNELS.updateInstall, (): null => {
    const updater = getUpdater()
    if (!updater) throw new AppError('APP_INTERNAL', '当前运行方式不安装更新（请使用安装版）')
    updater.install()
    return null
  })

  handle(IPC_CHANNELS.libraryPickRoot, async (): Promise<LibraryRootState> => {
    const { paths, database } = getAppContext()
    const picked = await dialog.showOpenDialog({
      title: '选择图库根目录',
      properties: ['openDirectory', 'createDirectory']
    })

    if (picked.canceled || picked.filePaths.length === 0) {
      return readLibraryRootState()
    }

    const candidate = picked.filePaths[0]
    const check = checkLibraryRoot({
      candidate,
      protectedRoots: resolveProtectedRoots(paths),
      sourceRoots: []
    })
    if (!check.ok) {
      throw new AppError('LIB_PATH_INVALID', check.reason)
    }

    writeSettings(database.db, { libraryRoot: check.normalized })
    return { root: check.normalized, selectedAt: new Date().toISOString() }
  })

  handle(IPC_CHANNELS.libraryImportIndex, async (payload): Promise<ImportLibrarySummaryDto> => {
    const { database, paths } = getAppContext()
    const input = payload as ImportLibraryPayload | undefined
    const settings = readSettings(database.db)
    const rootPath =
      typeof input?.rootPath === 'string' && input.rootPath.length > 0
        ? input.rootPath
        : settings.libraryRoot
    if (!rootPath) {
      throw new AppError('LIB_PATH_INVALID', '还没有选择图库目录')
    }
    if (settings.libraryRoot !== rootPath) {
      // 导入的目录同时成为图库目录，否则原图按另一个根解析会读不到
      const check = checkLibraryRoot({
        candidate: rootPath,
        protectedRoots: resolveProtectedRoots(paths),
        sourceRoots: []
      })
      if (!check.ok) {
        throw new AppError('LIB_PATH_INVALID', check.reason)
      }
    }

    const summary = await importLibraryIndex(database.db, {
      libraryRoot: rootPath,
      onProgress: (progress) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send(IPC_EVENTS.importProgress, progress)
          }
        }
      }
    })
    if (settings.libraryRoot !== summary.libraryRoot) {
      writeSettings(database.db, { libraryRoot: summary.libraryRoot })
    }
    return {
      libraryRoot: summary.libraryRoot,
      scanned: summary.scanned,
      imported: summary.imported,
      skipped: summary.skipped,
      failed: summary.failed,
      games: summary.games,
      accounts: summary.accounts,
      durationMs: summary.durationMs,
      failures: summary.failures
    }
  })

  handle(IPC_CHANNELS.dbHealth, (): DbHealth => {
    const { database } = getAppContext()
    return database.health()
  })

  /* ---------------- 来源发现与登记 ---------------- */

  handle(IPC_CHANNELS.sourcesDiscover, (): DiscoveredRootDto[] => {
    const { database } = getAppContext()
    const registered = listSources(database.db)
    const manualRoots = registered.filter((row) => row.kind === 'manual').map((row) => row.rootPath)

    const byRoot = new Map(registered.map((row) => [row.rootPath.toLowerCase(), row.sourceId]))

    return discoverSteamRoots(manualRoots).map((root) => ({
      rootPath: root.rootPath,
      kind: root.kind,
      exists: root.exists,
      readable: root.readable,
      registeredSourceId: byRoot.get(root.rootPath.toLowerCase()) ?? null,
      accounts: root.accounts.map((account) => ({
        accountId: account.accountId,
        steamId64: account.steamId64,
        accountName: account.accountName,
        personaName: account.personaName,
        hasScreenshotDir: account.hasScreenshotDir,
        gameDirectoryCount: account.gameDirectoryCount
      }))
    }))
  })

  handle(IPC_CHANNELS.sourcesList, (): RegisteredSourceDto[] => currentSources())

  handle(IPC_CHANNELS.sourcesAdd, async (payload): Promise<RegisteredSourceDto[]> => {
    const { database } = getAppContext()

    // 可以直接传目录（例如"把发现的来源一起加进来"），也可以弹选择框一次选多个
    const input = payload as { paths?: unknown; kind?: unknown } | undefined
    if (input?.kind !== undefined && input.kind !== 'image-folder') {
      throw new AppError('IPC_INVALID_INPUT', '截图来源类型不受支持')
    }
    const imageFolder = input?.kind === 'image-folder'
    let candidates: string[] = Array.isArray(input?.paths)
      ? input.paths.filter((item): item is string => typeof item === 'string')
      : []

    if (candidates.length === 0) {
      const picked = await dialog.showOpenDialog({
        title: imageFolder ? '选择普通截图文件夹' : '选择 Steam 数据根目录（可以一次选多个）',
        properties: ['openDirectory', 'multiSelections']
      })
      if (picked.canceled || picked.filePaths.length === 0) {
        return currentSources()
      }
      candidates = picked.filePaths
    }

    const problems: string[] = []
    for (const candidate of candidates) {
      try {
        const rootPath = imageFolder ? await validateImageFolder(candidate) : validateManualRoot(candidate)
        const existing = listSources(database.db).find(
          (row) => row.rootPath.toLowerCase() === rootPath.toLowerCase()
        )
        if (!existing) {
          insertSource(database.db, {
            sourceId: randomUUID(),
            rootPath,
            kind: imageFolder ? 'image-folder' : 'manual',
            createdAt: new Date().toISOString()
          })
        }
      } catch (error) {
        // 选错一个不该让其它目录白选：记下来，最后一起说
        problems.push(`${candidate}：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (problems.length > 0) {
      throw new AppError('LIB_PATH_INVALID', problems.join('；'))
    }
    return currentSources()
  })

  handle(IPC_CHANNELS.sourcesRemove, (payload): RegisteredSourceDto[] => {
    const { sourceId } = parseRemoveSource(payload)
    const { database } = getAppContext()
    deleteSource(database.db, sourceId)
    return currentSources()
  })

  /* ---------------- 扫描 ---------------- */

  handle(IPC_CHANNELS.scanStart, async (payload): Promise<ScanSummaryDto> => {
    const parsed = parseScanStart(payload)
    return startScan({ sourceId: parsed.sourceId, accountIds: parsed.accountIds })
  })

  handle(IPC_CHANNELS.scanCancel, (): ScanStatusDto => cancelScan())

  handle(IPC_CHANNELS.scanStatus, (): ScanStatusDto => getScanStatus())

  /* ---------------- 图库查询 ---------------- */

  handle(IPC_CHANNELS.libraryStats, (): LibraryStatsDto => {
    const { database } = getAppContext()
    return libraryStats(database.db)
  })

  handle(IPC_CHANNELS.libraryListGames, (payload): GalleryGameDto[] => {
    const { database } = getAppContext()
    const options = parseListGames(payload)
    return listGames(database.db, options).map(toGalleryGame)
  })

  handle(IPC_CHANNELS.libraryListManagedGames, async (payload): Promise<ManagedGameCatalogDto> => {
    const { accountKey = null } = parseListGames(payload)
    const { database } = getAppContext()
    const steam = await loadSteamGameLibrary()
    const accounts = new Map(
      listAccounts(database.db).map((account) => [account.accountKey, account.displayName ?? account.accountKey])
    )
    for (const account of steam.accounts) {
      const key = accountKeyFor(account.accountId)
      if (!accounts.has(key) || accounts.get(key) === key) accounts.set(key, account.name)
    }
    const indexed = listGames(database.db, { accountKey })
      .map((game) => ({ ...toGalleryGame(game), appId: game.appId }))
    return {
      games: mergeManagedGames(indexed, steam.games, accountKey),
      accounts: Array.from(accounts, ([key, label]) => ({ accountKey: key, label }))
    }
  })

  handle(IPC_CHANNELS.libraryListAccounts, (): AccountSummaryDto[] => {
    const { database } = getAppContext()
    return listAccounts(database.db)
  })

  handle(IPC_CHANNELS.libraryListAssets, (payload): GalleryPageDto => {
    const { database } = getAppContext()
    const options = parseListAssets(payload)
    const page = listAssets(database.db, options)
    return { items: page.items.map(toGalleryAsset), nextCursor: page.nextCursor }
  })

  handle(IPC_CHANNELS.libraryGetAsset, (payload): GalleryAssetDto => {
    const { assetId } = parseAssetId(payload)
    const { database } = getAppContext()
    const detail = getAsset(database.db, assetId)
    if (!detail) {
      throw new AppError('IPC_INVALID_INPUT', '资产不存在')
    }
    return toGalleryAsset(detail)
  })

  /* ---------------- 归档（本地收集） ---------------- */

  handle(IPC_CHANNELS.archiveStart, async (payload): Promise<ArchiveSummaryDto> => {
    return runArchive(parseArchiveStart(payload))
  })

  handle(IPC_CHANNELS.archiveCancel, (): ArchiveStatusDto => cancelArchive())

  handle(IPC_CHANNELS.archiveStatus, (): ArchiveStatusDto => getArchiveStatus())

  handle(IPC_CHANNELS.archiveReconcile, () => reconcileNow())

  handle(IPC_CHANNELS.libraryCopyState, (): LibraryCopyStateDto => getLibraryCopyState())

  /* ---------------- 导出 ---------------- */

  handle(IPC_CHANNELS.exportPickDir, async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择导出目录',
      properties: ['openDirectory', 'createDirectory']
    })
    return {
      targetDir: picked.canceled || picked.filePaths.length === 0 ? null : picked.filePaths[0]
    }
  })

  // 仅能定位本进程最近一次成功导出的单个文件，不能从渲染进程传任意路径给系统。
  let lastExportFile: string | undefined
  handle(IPC_CHANNELS.exportReveal, async (file) => {
    if (!lastExportFile || file !== lastExportFile || !(await stat(file).catch(() => null))?.isFile()) {
      throw new AppError('SRC_NOT_FOUND', '找不到刚导出的文件，请检查目标目录。')
    }
    shell.showItemInFolder(file)
    return null
  })

  handle(IPC_CHANNELS.exportStart, async (payload): Promise<ExportSummaryDto> => {
    const parsed = parseExportStart(payload)
    if (!(await stat(parsed.targetDir).catch(() => null))?.isDirectory()) {
      throw new AppError('LIB_PATH_INVALID', '导出目录不可用，请重新选择目录。')
    }
    const summary = await runExport(parsed)
    if (summary.singleFile) lastExportFile = summary.singleFile
    return summary
  })

  handle(IPC_CHANNELS.exportCancel, (): ExportStatusDto => cancelExport())

  handle(IPC_CHANNELS.exportStatus, (): ExportStatusDto => getExportStatus())

  /* ---------------- 远端备份（WebDAV） ---------------- */

  handle(IPC_CHANNELS.syncConnect, async (payload): Promise<RemoteConnectionDto> => {
    return connectRemote(parseConnectRemote(payload))
  })

  handle(IPC_CHANNELS.syncPickFolder, async (): Promise<string | null> => {
    const picked = await dialog.showOpenDialog({
      title: '选择远端备份目录（可以是 NAS 共享或已映射的网络盘）',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) {
      return null
    }
    return picked.filePaths[0] ?? null
  })

  handle(IPC_CHANNELS.syncBrowse, async (payload): Promise<RemoteBrowseDto> => {
    const input = parseBrowseRemote(payload)
    return browseRemote({
      kind: input.kind,
      address: input.address,
      username: input.username,
      password: input.password,
      path: input.path
    })
  })

  handle(IPC_CHANNELS.syncSummary, (): SyncSummaryDto => syncSummary())

  handle(IPC_CHANNELS.syncTargets, (): RemoteTargetDto[] => remoteTargets())

  handle(IPC_CHANNELS.syncAll, (): { started: boolean; error?: string } => startSyncAll())

  handle(IPC_CHANNELS.syncAllCancel, () => { cancelSyncAll(); return null })

  handle(IPC_CHANNELS.syncAllState, (): SyncAllStatusDto => getSyncAllState())

  handle(IPC_CHANNELS.jobsList, (): JobSummaryDto[] => listJobs())

  handle(IPC_CHANNELS.jobsCancel, (payload): JobSummaryDto[] => {
    const input = payload as { id?: unknown } | undefined
    if (typeof input?.id !== 'string' || input.id.length === 0) {
      throw new AppError('IPC_INVALID_INPUT', '任务 id 不合法')
    }
    return cancelJob(input.id)
  })

  handle(IPC_CHANNELS.syncDisconnect, (payload): RemoteStateDto => {
    const input = payload as { remoteId?: unknown } | undefined
    const remoteId = typeof input?.remoteId === 'string' ? input.remoteId : undefined
    // 指定了具体地址就是"移除这个备份地址"；不指定时保留旧的"断开"语义
    if (remoteId) {
      removeRemoteTarget(remoteId)
      return getRemoteState()
    }
    return disconnectRemote()
  })

  handle(IPC_CHANNELS.syncState, (): RemoteStateDto => getRemoteState())

  handle(IPC_CHANNELS.uploadStart, async (payload): Promise<UploadSummaryDto> => {
    return runUpload(parseUploadStart(payload))
  })

  handle(IPC_CHANNELS.uploadCancel, (): UploadStatusDto => cancelUpload())

  handle(IPC_CHANNELS.uploadStatus, (): UploadStatusDto => getUploadStatus())

  /* ---------------- 从远端恢复 ---------------- */

  handle(IPC_CHANNELS.syncCatalog, async (payload: unknown): Promise<RemoteCatalogDto> =>
    scanRemoteCatalog(parseRestoreStart(payload).remoteId))

  handle(IPC_CHANNELS.restoreStart, async (payload): Promise<RestoreSummaryDto> => {
    return runRestore(parseRestoreStart(payload))
  })

  handle(IPC_CHANNELS.restoreCancel, (): RestoreStatusDto => cancelRestore())

  handle(IPC_CHANNELS.restoreStatus, (): RestoreStatusDto => getRestoreStatus())
}
