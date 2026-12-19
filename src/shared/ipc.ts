/**
 * IPC 通道与渲染层可见接口的唯一事实来源。
 *
 * 渲染层拿不到 ipcRenderer，只能调用 preload 通过 contextBridge 暴露的方法；
 * 方法清单与通道名都在这里定义，新增通道必须同时加入白名单与主进程的输入校验。
 */

import type { Err, Ok } from './errors'
import type { ManagedGameCatalogDto } from './managed-games'
import type { SteamClipCatalog, SteamClipExportState, SteamClipExportTarget, SteamClipPlayback, SteamMediaRange } from './steam-clip'
import type { SteamScreenshotPreview, SteamScreenshotResult, SteamScreenshotState, SteamScreenshotTarget } from './steam-screenshot'
import type {
  AccountSummaryDto,
  ArchiveStatusDto,
  ArchiveSummaryDto,
  ExportLayoutType,
  ExportStatusDto,
  ExportSummaryDto,
  ImportLibraryPayload,
  ImportLibraryProgressDto,
  ImportLibrarySummaryDto,
  LibraryCopyStateDto,
  UpdateStateDto,
  RemoteConnectionDto,
  RemoteStateDto,
  UploadStatusDto,
  RemoteCatalogDto,
  PreviewStatsDto,
  SteamKeyStatusDto,
  CompleteNamesResultDto,
  RenameGamePayload,
  RestoreStatusDto,
  RestoreSummaryDto,
  UploadSummaryDto,
  AppInfo,
  AssetSortType,
  DbHealth,
  DiscoveredRootDto,
  GalleryAssetDto,
  GalleryGameDto,
  GalleryPageDto,
  LibraryRootState,
  LibraryStatsDto,
  JobSummaryDto,
  RemoteBrowseDto,
  RemoteTargetDto,
  SyncAllStatusDto,
  SyncSummaryDto,
  RemoteKind,
  RegisteredSourceDto,
  ScanStatusDto,
  ScanSummaryDto,
  Settings
} from './types'

export const IPC_CHANNELS = {
  steamClipsList: 'steamclips:list',
  steamClipsPickFolder: 'steamclips:pickFolder',
  steamClipsClearFolder: 'steamclips:clearFolder',
  steamClipPrepare: 'steamclips:prepare',
  steamClipCancel: 'steamclips:cancel',
  steamClipExport: 'steamclips:export',
  steamClipExportState: 'steamclips:exportState',
  steamClipExportCancel: 'steamclips:cancelExport',
  steamScreenshotTargets: 'steamscreenshots:targets',
  steamScreenshotPreview: 'steamscreenshots:preview',
  steamScreenshotRun: 'steamscreenshots:run',
  steamScreenshotState: 'steamscreenshots:state',
  steamScreenshotCancel: 'steamscreenshots:cancel',
  steamScreenshotUndo: 'steamscreenshots:undo',
  // 应用与设置（工程基础阶段）
  appGetInfo: 'app:getInfo',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  libraryPreviewStats: 'library:previewStats',
  libraryPickRoot: 'library:pickRoot',
  dbHealth: 'db:health',
  // 来源
  sourcesDiscover: 'sources:discover',
  sourcesList: 'sources:list',
  sourcesAdd: 'sources:add',
  sourcesRemove: 'sources:remove',
  // 扫描
  scanStart: 'scan:start',
  scanCancel: 'scan:cancel',
  scanStatus: 'scan:status',
  // 图库查询
  libraryStats: 'library:stats',
  libraryListGames: 'library:listGames',
  libraryListManagedGames: 'library:listManagedGames',
  steamLaunchGame: 'steam:launchGame',
  libraryListAccounts: 'library:listAccounts',
  libraryListAssets: 'library:listAssets',
  libraryGetAsset: 'library:getAsset',
  // 归档（本地收集）与导出
  archiveStart: 'archive:start',
  archiveCancel: 'archive:cancel',
  archiveStatus: 'archive:status',
  archiveReconcile: 'archive:reconcile',
  libraryCopyState: 'library:copyState',
  /** 从图库目录（originals/ + metadata/）重建索引 */
  libraryImportIndex: 'library:importIndex',
  exportReveal: 'export:reveal',
  exportPickDir: 'export:pickDir',
  exportStart: 'export:start',
  exportCancel: 'export:cancel',
  exportStatus: 'export:status',
  // 远端备份（WebDAV）
  syncConnect: 'sync:connect',
  /** 选择"文件夹远端"的目录 */
  syncPickFolder: 'sync:pickFolder',
  /** 浏览远端目录（连接前就能用，避免手拼地址） */
  syncBrowse: 'sync:browse',
  /** 同步链路总览（来源 → 图库 → 远端） */
  syncSummary: 'sync:summary',
  /** 备份地址列表（可以配多个） */
  syncTargets: 'sync:targets',
  /** 一键同步：扫描来源 + 备份到全部地址（后台跑，立即返回） */
  syncAll: 'sync:all',
  syncAllCancel: 'sync:allCancel',
  /** 上一轮一键同步的结果 */
  syncAllState: 'sync:allState',
  /** 统一任务视图：四个任务的状态与取消 */
  jobsList: 'jobs:list',
  jobsCancel: 'jobs:cancel',
  syncDisconnect: 'sync:disconnect',
  syncState: 'sync:state',
  uploadStart: 'upload:start',
  uploadCancel: 'upload:cancel',
  uploadStatus: 'upload:status',
  // 从远端恢复
  syncCatalog: 'sync:catalog',
  restoreStart: 'restore:start',
  restoreCancel: 'restore:cancel',
  restoreStatus: 'restore:status',
  // 游戏信息补全（Steam Web API 名称）
  steamKeyStatus: 'steam:keyStatus',
  steamSaveKey: 'steam:saveKey',
  steamCompleteNames: 'steam:completeNames',
  libraryRenameGame: 'library:renameGame',
  // 应用更新（GitHub Releases）
  updateStatus: 'update:status',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install'
} as const

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS]

/** 主进程主动推送的通道（不参与 invoke 白名单）。 */
export const IPC_EVENTS = {
  scanProgress: 'scan:progress',
  archiveProgress: 'archive:progress',
  exportProgress: 'export:progress',
  uploadProgress: 'upload:progress',
  restoreProgress: 'restore:progress',
  importProgress: 'library:importProgress',
  updateProgress: 'update:progress',
  previewReady: 'preview:ready'
} as const

/** 暴露给渲染层的方法名白名单（invoke 型）。 */
export const EXPOSED_METHODS = [
  'listSteamClips', 'pickSteamClipsFolder', 'clearSteamClipsFolder',
  'prepareSteamClip', 'cancelSteamClip', 'exportSteamClip', 'getSteamClipExportState', 'cancelSteamClipExport',
  'getSteamScreenshotTargets', 'previewSteamScreenshots', 'restoreSteamScreenshots',
  'getSteamScreenshotState', 'cancelSteamScreenshots', 'undoSteamScreenshots',
  'getAppInfo',
  'getSettings',
  'updateSettings',
  'getPreviewStats',
  'pickLibraryRoot',
  'runDbHealth',
  'discoverSources',
  'listSources',
  'addSource',
  'removeSource',
  'startScan',
  'cancelScan',
  'getScanStatus',
  'getLibraryStats',
  'listGames',
  'listManagedGames',
  'launchSteamGame',
  'listAccounts',
  'listAssets',
  'getAsset',
  'startArchive',
  'cancelArchive',
  'getArchiveStatus',
  'reconcileLibrary',
  'importLibraryIndex',
  'getLibraryCopyState',
  'revealExport',
  'pickExportDir',
  'startExport',
  'cancelExport',
  'getExportStatus',
  'connectRemote',
  'pickRemoteFolder',
  'browseRemote',
  'getSyncSummary',
  'listRemoteTargets',
  'syncAll',
  'cancelSyncAll',
  'getSyncAllState',
  'listJobs',
  'cancelJob',
  'disconnectRemote',
  'getRemoteState',
  'startUpload',
  'cancelUpload',
  'getUploadStatus',
  'scanRemoteCatalog',
  'startRestore',
  'cancelRestore',
  'getRestoreStatus',
  'getSteamKeyStatus',
  'saveSteamApiKey',
  'completeGameNames',
  'renameGame',
  'getUpdateState',
  'checkForUpdates',
  'downloadUpdate',
  'installUpdate'
] as const

export type ExposedMethod = (typeof EXPOSED_METHODS)[number]

/** 事件型方法单独列出：它们不走 invoke，也不需要通道映射校验。 */
export const EVENT_METHODS = [
  'onScanProgress',
  'offScanProgress',
  'onArchiveProgress',
  'offArchiveProgress',
  'onExportProgress',
  'offExportProgress',
  'onUploadProgress',
  'offUploadProgress',
  'onRestoreProgress',
  'offRestoreProgress',
  'onImportProgress',
  'offImportProgress',
  'onUpdateProgress',
  'offUpdateProgress',
  'onPreviewReady',
  'offPreviewReady'
] as const

/** 方法名到通道的映射：preload 与主进程共用，避免两处清单漂移。 */
export const METHOD_TO_CHANNEL: Readonly<Record<ExposedMethod, IpcChannel>> = {
  listSteamClips: IPC_CHANNELS.steamClipsList,
  pickSteamClipsFolder: IPC_CHANNELS.steamClipsPickFolder,
  clearSteamClipsFolder: IPC_CHANNELS.steamClipsClearFolder,
  prepareSteamClip: IPC_CHANNELS.steamClipPrepare,
  cancelSteamClip: IPC_CHANNELS.steamClipCancel,
  exportSteamClip: IPC_CHANNELS.steamClipExport,
  getSteamClipExportState: IPC_CHANNELS.steamClipExportState,
  cancelSteamClipExport: IPC_CHANNELS.steamClipExportCancel,
  getSteamScreenshotTargets: IPC_CHANNELS.steamScreenshotTargets,
  previewSteamScreenshots: IPC_CHANNELS.steamScreenshotPreview,
  restoreSteamScreenshots: IPC_CHANNELS.steamScreenshotRun,
  getSteamScreenshotState: IPC_CHANNELS.steamScreenshotState,
  cancelSteamScreenshots: IPC_CHANNELS.steamScreenshotCancel,
  undoSteamScreenshots: IPC_CHANNELS.steamScreenshotUndo,
  getAppInfo: IPC_CHANNELS.appGetInfo,
  getSettings: IPC_CHANNELS.settingsGet,
  updateSettings: IPC_CHANNELS.settingsUpdate,
  getPreviewStats: IPC_CHANNELS.libraryPreviewStats,
  pickLibraryRoot: IPC_CHANNELS.libraryPickRoot,
  runDbHealth: IPC_CHANNELS.dbHealth,
  discoverSources: IPC_CHANNELS.sourcesDiscover,
  listSources: IPC_CHANNELS.sourcesList,
  addSource: IPC_CHANNELS.sourcesAdd,
  removeSource: IPC_CHANNELS.sourcesRemove,
  startScan: IPC_CHANNELS.scanStart,
  cancelScan: IPC_CHANNELS.scanCancel,
  getScanStatus: IPC_CHANNELS.scanStatus,
  getLibraryStats: IPC_CHANNELS.libraryStats,
  listGames: IPC_CHANNELS.libraryListGames,
  listManagedGames: IPC_CHANNELS.libraryListManagedGames,
  launchSteamGame: IPC_CHANNELS.steamLaunchGame,
  listAccounts: IPC_CHANNELS.libraryListAccounts,
  listAssets: IPC_CHANNELS.libraryListAssets,
  getAsset: IPC_CHANNELS.libraryGetAsset,
  startArchive: IPC_CHANNELS.archiveStart,
  cancelArchive: IPC_CHANNELS.archiveCancel,
  getArchiveStatus: IPC_CHANNELS.archiveStatus,
  reconcileLibrary: IPC_CHANNELS.archiveReconcile,
  importLibraryIndex: IPC_CHANNELS.libraryImportIndex,
  getLibraryCopyState: IPC_CHANNELS.libraryCopyState,
  revealExport: IPC_CHANNELS.exportReveal,
  pickExportDir: IPC_CHANNELS.exportPickDir,
  startExport: IPC_CHANNELS.exportStart,
  cancelExport: IPC_CHANNELS.exportCancel,
  getExportStatus: IPC_CHANNELS.exportStatus,
  connectRemote: IPC_CHANNELS.syncConnect,
  pickRemoteFolder: IPC_CHANNELS.syncPickFolder,
  browseRemote: IPC_CHANNELS.syncBrowse,
  getSyncSummary: IPC_CHANNELS.syncSummary,
  listRemoteTargets: IPC_CHANNELS.syncTargets,
  syncAll: IPC_CHANNELS.syncAll,
  cancelSyncAll: IPC_CHANNELS.syncAllCancel,
  getSyncAllState: IPC_CHANNELS.syncAllState,
  listJobs: IPC_CHANNELS.jobsList,
  cancelJob: IPC_CHANNELS.jobsCancel,
  disconnectRemote: IPC_CHANNELS.syncDisconnect,
  getRemoteState: IPC_CHANNELS.syncState,
  startUpload: IPC_CHANNELS.uploadStart,
  cancelUpload: IPC_CHANNELS.uploadCancel,
  getUploadStatus: IPC_CHANNELS.uploadStatus,
  scanRemoteCatalog: IPC_CHANNELS.syncCatalog,
  startRestore: IPC_CHANNELS.restoreStart,
  cancelRestore: IPC_CHANNELS.restoreCancel,
  getRestoreStatus: IPC_CHANNELS.restoreStatus,
  getSteamKeyStatus: IPC_CHANNELS.steamKeyStatus,
  saveSteamApiKey: IPC_CHANNELS.steamSaveKey,
  completeGameNames: IPC_CHANNELS.steamCompleteNames,
  renameGame: IPC_CHANNELS.libraryRenameGame,
  getUpdateState: IPC_CHANNELS.updateStatus,
  checkForUpdates: IPC_CHANNELS.updateCheck,
  downloadUpdate: IPC_CHANNELS.updateDownload,
  installUpdate: IPC_CHANNELS.updateInstall
}

export type IpcResult<T> = Ok<T> | Err

export interface ScanStartPayload {
  readonly sourceId: string
  /** 为空表示扫描该来源下全部有截图的账号 */
  readonly accountIds?: readonly string[]
}

export interface ListGamesPayload {
  readonly query?: string | null
  readonly installed?: boolean | null
  readonly accountKey?: string | null
}

export interface ListAssetsPayload {
  readonly capturedFrom?: string
  readonly capturedTo?: string
  readonly gameKey?: string | null
  readonly accountKey?: string | null
  readonly installed?: boolean | null
  readonly query?: string | null
  readonly sort?: AssetSortType
  readonly cursor?: string | null
  readonly limit?: number
}

export interface RemoveSourcePayload {
  readonly sourceId: string
}

export interface AssetIdPayload {
  readonly assetId: string
}

export interface ArchiveStartPayload {
  readonly gameKeys?: readonly string[]
  readonly assetIds?: readonly string[]
}

export interface ExportStartPayload {
  readonly targetDir: string
  readonly layout: ExportLayoutType
  readonly gameKeys?: readonly string[]
  readonly assetIds?: readonly string[]
}

export interface ReconcileResultDto {
  readonly checked: number
  readonly missing: number
  readonly stagingCleaned: number
}

export interface ExportDirStateDto {
  readonly targetDir: string | null
}

export interface BrowseRemotePayload {
  readonly kind?: RemoteKind
  readonly baseUrl?: string
  readonly username?: string
  readonly password?: string
  readonly folderPath?: string
  /** 相对浏览根的路径；空表示根 */
  readonly path?: string
}

export interface ConnectRemotePayload {
  /** 不传按 webdav 处理（老调用方的兼容路径） */
  readonly kind?: RemoteKind
  /** WebDAV 地址；kind 为 folder 时忽略 */
  readonly baseUrl?: string
  /** 文件夹远端的绝对路径；kind 为 folder 时必填 */
  readonly folderPath?: string
  readonly username?: string
  readonly password?: string
  readonly libraryId?: string | null
}

export interface PreviewReadyPayload {
  readonly assetId: string
  readonly size: 'preview' | 'mini'
}

export interface RestoreStartPayload {
  readonly remoteId?: string
  /** 只恢复这些游戏；为空表示全部 */
  readonly gameKeys?: readonly string[]
}

export interface UploadStartPayload {
  /** 忽略退避窗口，立刻重试失败项 */
  readonly forceRetry?: boolean
}

/** 渲染层可用的接口，由 preload 注入到 window.api。 */
export interface RendererApi {
  listSteamClips(): Promise<IpcResult<SteamClipCatalog>>
  pickSteamClipsFolder(): Promise<IpcResult<SteamClipCatalog | null>>
  clearSteamClipsFolder(): Promise<IpcResult<SteamClipCatalog>>
  prepareSteamClip(input: { id: string; compatible?: boolean }): Promise<IpcResult<SteamClipPlayback>>
  cancelSteamClip(): Promise<IpcResult<null>>
  exportSteamClip(input: SteamClipExportTarget & { range?: SteamMediaRange }): Promise<IpcResult<{ fileName: string } | null>>
  getSteamClipExportState(input: SteamClipExportTarget): Promise<IpcResult<SteamClipExportState | null>>
  cancelSteamClipExport(input: SteamClipExportTarget): Promise<IpcResult<boolean>>
  getSteamScreenshotTargets(): Promise<IpcResult<SteamScreenshotTarget[]>>
  previewSteamScreenshots(input: { targetId: string; accountId: string; gameKeys: string[] }): Promise<IpcResult<SteamScreenshotPreview>>
  restoreSteamScreenshots(input: { planId: string }): Promise<IpcResult<SteamScreenshotResult>>
  getSteamScreenshotState(): Promise<IpcResult<SteamScreenshotState>>
  cancelSteamScreenshots(): Promise<IpcResult<null>>
  undoSteamScreenshots(input: { jobId: string }): Promise<IpcResult<null>>
  getAppInfo(): Promise<IpcResult<AppInfo>>
  getSettings(): Promise<IpcResult<Settings>>
  updateSettings(patch: Partial<Settings>): Promise<IpcResult<Settings>>
  getPreviewStats(): Promise<IpcResult<PreviewStatsDto>>
  pickLibraryRoot(): Promise<IpcResult<LibraryRootState>>
  /** Steam Web API Key 是否已配置（密钥只存加密文件，不回传渲染层） */
  getSteamKeyStatus(): Promise<IpcResult<SteamKeyStatusDto>>
  /** 保存或清除（传空串）Steam Web API Key */
  saveSteamApiKey(apiKey: string): Promise<IpcResult<SteamKeyStatusDto>>
  /** 联网抓取商店应用目录并补全缺失的游戏名 */
  completeGameNames(): Promise<IpcResult<CompleteNamesResultDto>>
  /** 手动给游戏起别名（优先级最高，自动补全不会覆盖） */
  renameGame(payload: RenameGamePayload): Promise<IpcResult<GalleryGameDto[]>>
  runDbHealth(): Promise<IpcResult<DbHealth>>

  discoverSources(): Promise<IpcResult<DiscoveredRootDto[]>>
  listSources(): Promise<IpcResult<RegisteredSourceDto[]>>
  /** 打开目录选择（可多选）并登记来源；也可以直接传一组目录 */
  addSource(payload?: { readonly paths?: readonly string[]; readonly kind?: 'image-folder' }): Promise<IpcResult<RegisteredSourceDto[]>>
  removeSource(payload: RemoveSourcePayload): Promise<IpcResult<RegisteredSourceDto[]>>

  startScan(payload: ScanStartPayload): Promise<IpcResult<ScanSummaryDto>>
  cancelScan(): Promise<IpcResult<ScanStatusDto>>
  getScanStatus(): Promise<IpcResult<ScanStatusDto>>

  getLibraryStats(): Promise<IpcResult<LibraryStatsDto>>
  listGames(payload?: ListGamesPayload): Promise<IpcResult<GalleryGameDto[]>>
  listManagedGames(payload?: { readonly accountKey?: string | null }): Promise<IpcResult<ManagedGameCatalogDto>>
  launchSteamGame(payload: { readonly appId: string }): Promise<IpcResult<void>>
  listAccounts(): Promise<IpcResult<AccountSummaryDto[]>>
  listAssets(payload?: ListAssetsPayload): Promise<IpcResult<GalleryPageDto>>
  getAsset(payload: AssetIdPayload): Promise<IpcResult<GalleryAssetDto>>

  startArchive(payload?: ArchiveStartPayload): Promise<IpcResult<ArchiveSummaryDto>>
  cancelArchive(): Promise<IpcResult<ArchiveStatusDto>>
  getArchiveStatus(): Promise<IpcResult<ArchiveStatusDto>>
  reconcileLibrary(): Promise<IpcResult<ReconcileResultDto>>
  getLibraryCopyState(): Promise<IpcResult<LibraryCopyStateDto>>
  /** 从图库目录里的说明文件重建索引（换机器、图库放在网络盘时用） */
  importLibraryIndex(payload?: ImportLibraryPayload): Promise<IpcResult<ImportLibrarySummaryDto>>

  revealExport(file: string): Promise<IpcResult<null>>
  pickExportDir(): Promise<IpcResult<ExportDirStateDto>>
  startExport(payload: ExportStartPayload): Promise<IpcResult<ExportSummaryDto>>
  cancelExport(): Promise<IpcResult<ExportStatusDto>>
  getExportStatus(): Promise<IpcResult<ExportStatusDto>>

  connectRemote(payload: ConnectRemotePayload): Promise<IpcResult<RemoteConnectionDto>>
  /** 选择文件夹远端的目录（取消返回 null） */
  pickRemoteFolder(): Promise<IpcResult<string | null>>
  /** 连接前浏览远端目录：点进去选，不用手拼地址 */
  browseRemote(payload: BrowseRemotePayload): Promise<IpcResult<RemoteBrowseDto>>
  /** 同步链路总览：来源 → 图库 → 远端，一眼看清哪边到哪边 */
  getSyncSummary(): Promise<IpcResult<SyncSummaryDto>>
  /** 备份地址列表：本机盘 / NAS 共享 / WebDAV 可以同时存在多个 */
  listRemoteTargets(): Promise<IpcResult<RemoteTargetDto[]>>
  /** 一键同步：后台开始跑，立即返回（进度看任务条） */
  syncAll(): Promise<IpcResult<{ started: boolean; error?: string }>>
  /** 当前运行状态和最近一次同步结果 */
  getSyncAllState(): Promise<IpcResult<SyncAllStatusDto>>
  cancelSyncAll(): Promise<IpcResult<null>>
  /** 统一任务视图 */
  listJobs(): Promise<IpcResult<JobSummaryDto[]>>
  cancelJob(payload: { readonly id: string }): Promise<IpcResult<JobSummaryDto[]>>
  /** 不传 id 时断开第一个；传 id 只断开那一个 */
  disconnectRemote(payload?: { readonly remoteId?: string }): Promise<IpcResult<RemoteStateDto>>
  getRemoteState(): Promise<IpcResult<RemoteStateDto>>
  startUpload(payload?: UploadStartPayload): Promise<IpcResult<UploadSummaryDto>>
  cancelUpload(): Promise<IpcResult<UploadStatusDto>>
  getUploadStatus(): Promise<IpcResult<UploadStatusDto>>

  scanRemoteCatalog(payload?: { readonly remoteId: string }): Promise<IpcResult<RemoteCatalogDto>>
  startRestore(payload?: RestoreStartPayload): Promise<IpcResult<RestoreSummaryDto>>
  cancelRestore(): Promise<IpcResult<RestoreStatusDto>>
  getRestoreStatus(): Promise<IpcResult<RestoreStatusDto>>

  /** 订阅进度事件；同一时刻只保留一个监听器 */
  onScanProgress(listener: (progress: ScanStatusDto) => void): void
  offScanProgress(): void
  onArchiveProgress(listener: (status: ArchiveStatusDto) => void): void
  offArchiveProgress(): void
  onExportProgress(listener: (status: ExportStatusDto) => void): void
  offExportProgress(): void
  onUploadProgress(listener: (status: UploadStatusDto) => void): void
  offUploadProgress(): void
  onRestoreProgress(listener: (status: RestoreStatusDto) => void): void
  offRestoreProgress(): void
  /** 某张图的预览已生成，界面可以换成更清晰也更轻的预览 */
  /** 应用更新：当前状态、手动检查、下载、重启安装 */
  getUpdateState(): Promise<IpcResult<UpdateStateDto>>
  checkForUpdates(): Promise<IpcResult<UpdateStateDto>>
  downloadUpdate(): Promise<IpcResult<UpdateStateDto>>
  installUpdate(): Promise<IpcResult<null>>
  onUpdateProgress(listener: (state: UpdateStateDto) => void): void
  offUpdateProgress(): void
  onImportProgress(listener: (progress: ImportLibraryProgressDto) => void): void
  offImportProgress(): void
  onPreviewReady(listener: (payload: PreviewReadyPayload) => void): void
  offPreviewReady(): void
}
