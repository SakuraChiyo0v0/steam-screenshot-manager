import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  BasketIcon,
  ImagesIcon,
  HouseIcon,
  PlayIcon,
  FilmStripIcon,
  SquaresFourIcon,
  CloudArrowUpIcon,
  GearSixIcon,
  SunIcon,
  MoonIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  FolderOpenIcon,
  XIcon,
  CheckIcon,
  HardDrivesIcon,
  DesktopIcon,
  CaretDownIcon,
  CaretRightIcon,
  WarningCircleIcon,
  ArrowsClockwiseIcon,
  TrashIcon,
  ArrowClockwiseIcon,
  PaletteIcon,
  KeyIcon,
  CloudIcon,
  ImageSquareIcon,
  TimerIcon,
  TrayIcon,
  PowerIcon,
  InfoIcon,
  WrenchIcon
} from '@phosphor-icons/react'
import type { ListAssetsPayload } from '@shared/ipc'
import type { ManagedGameCatalogDto, ManagedGameDto } from '@shared/managed-games'
import type { SteamMediaKind } from '@shared/steam-clip'
import { parseInlineMarkdown, parseReleaseNotes, type InlineToken } from '@shared/changelog'
import type {
  AccountSummaryDto,
  DiscoveredRootDto,
  GalleryAssetDto,
  CapabilityItemDto,
  LibraryStatsDto,
  PreviewStatsDto,
  SteamKeyStatusDto,
  RemoteStateDto,
  RemoteTargetDto,
  RegisteredSourceDto,
  UpdateStateDto,
  ScanStatusDto,
  Settings
} from '@shared/types'
import {
  IMAGE_FAILURE_KEYS,
  isAssetUnavailable,
  mergeAssetPages,
  resolveLibraryViewState,
  selectGalleryAssets,
  withFailedImage,
  withRetryToken,
  withoutFailedImage
} from '@shared/gallery-view'
import { call, getApi } from './api'
import {
  accountLabel,
  dateOrder,
  formatBytes,
  formatGameActivity,
  toGameCard,
  toViewerItem,
  type ViewerItem
} from './view-model'
import { QuickSearch } from './QuickSearch'
import { PhotoBasket } from './PhotoBasket'
import { addPhotos, removePhoto, exportPhotos, type Basket } from './photoSelection'
import { Viewer } from './Viewer'
import { GalleryCompare } from './GalleryCompare'
import { Modal } from './Modal'
import { RemoteBrowser } from './RemoteBrowser'
import { SetupChecklist, type SetupStep } from './SetupChecklist'
import { describeError } from '@shared/messages'
import { Diagnostics } from './Diagnostics'
import { SyncCenter } from './SyncCenter'
import { SettingsCard, SettingsExpander, SettingsFooter, SettingsGroup, SettingsRow, Switch } from './SettingsUI'
import { SteamClips } from './SteamClips'
import { Home } from './Home'
import './game-detail.css'

type Page = 'home' | 'library' | 'all' | 'clips' | 'sync' | 'settings'
type Theme = 'dark' | 'light' | 'system'
type InstalledFilter = 'all' | 'installed' | 'uninstalled'

const nav = [
  { id: 'home', title: '首页', icon: HouseIcon },
  { id: 'library', title: '游戏库', icon: SquaresFourIcon },
  { id: 'all', title: '全部截图', icon: ImagesIcon },
  { id: 'clips', title: 'Steam 录像', icon: FilmStripIcon },
  { id: 'sync', title: '同步中心', icon: CloudArrowUpIcon }
] as const

const GAME_MEDIA_OPTIONS = [
  { kind: 'screenshot', label: '截图' },
  { kind: 'clip', label: '已保存剪辑' },
  { kind: 'background', label: '后台录像' }
] as const

type GameMediaKind = (typeof GAME_MEDIA_OPTIONS)[number]['kind']

const PAGE_SIZE = 200
const IMAGE_FOLDER_ACCOUNT_KEY = 'image-folders'

function readTheme(): Theme {
  try {
    const value = localStorage.getItem('ssm-ui-theme')
    return value === 'light' || value === 'system' ? value : 'dark'
  } catch {
    return 'dark'
  }
}

function errorMessage(error: unknown): string {
  return describeError(error instanceof Error ? error.message : String(error))
}

/**
 * 更新日志的行内 Markdown（粗体 / 行内代码）→ React 节点。
 *
 * 更新内容是给 Release 正文用的 Markdown；直接当纯文本显示会露出 `**修复……**` 和一串反引号。
 * 这里只认两种标记，别的一律当普通文本（不吞字符、不解析链接）。
 */
function InlineTokens({ tokens }: { tokens: readonly InlineToken[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === 'code') {
          return (
            <code className="update-notes__code" key={index}>
              {token.text}
            </code>
          )
        }
        if (token.kind === 'strong') {
          return (
            <strong key={index}>
              <InlineTokens tokens={token.tokens} />
            </strong>
          )
        }
        return <span key={index}>{token.text}</span>
      })}
    </>
  )
}

export function App() {
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [systemDark, setSystemDark] = useState(
    matchMedia('(prefers-color-scheme: dark)').matches
  )
  const [page, setPage] = useState<Page>('home')
  const [selectedGame, setSelectedGame] = useState<ManagedGameDto | null>(null)
  const gameId = selectedGame?.gameKey ?? null
  const [gameMedia, setGameMedia] = useState<GameMediaKind>('screenshot')
  const [recordingKind, setRecordingKind] = useState<SteamMediaKind>('clip')
  const [launchingAppId, setLaunchingAppId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [accountFilter, setAccountFilter] = useState<string | null>(null)
  const gameAppId = selectedGame?.kind === 'steam' ? selectedGame.appId : null
  const gameAccountId = accountFilter?.startsWith('steam-') ? accountFilter.slice('steam-'.length) : undefined
  const gameVideoKind = gameAppId && gameMedia !== 'screenshot' ? gameMedia : null
  const [installedFilter, setInstalledFilter] = useState<InstalledFilter>('all')
  // 游戏库与相册各自保留上一次排序。
  const readStored = (key: string, fallback: string): string => {
    try {
      return window.localStorage.getItem(key) ?? fallback
    } catch {
      return fallback
    }
  }
  const [sortLibrary, setSortLibrary] = useState(() => readStored('ssm.sort.library', 'played'))
  const [sortAlbum, setSortAlbum] = useState(() => readStored('ssm.sort.album', 'recent'))
  /** 排序弹层：原生 select 的弹层由系统绘制，深色主题下是白底白字，改用 DOM 弹层统一跟随主题。 */
  const [sortMenuOpen, setSortMenuOpen] = useState(false)
  const sortMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!sortMenuOpen) {
      return
    }
    const onPointerDown = (event: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(event.target as Node)) {
        setSortMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSortMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [sortMenuOpen])

  const [accounts, setAccounts] = useState<AccountSummaryDto[]>([])
  const [stats, setStats] = useState<LibraryStatsDto | null>(null)
  const [games, setGames] = useState<ManagedGameDto[]>([])
  const [managedAccounts, setManagedAccounts] = useState<ManagedGameCatalogDto['accounts']>([])
  const [catalogAccountKey, setCatalogAccountKey] = useState<string | null>(null)
  const [homeFocusRevision, setHomeFocusRevision] = useState(0)
  const [assets, setAssets] = useState<GalleryAssetDto[]>([])
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [selecting, setSelecting] = useState(false)
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set())
  const [basketOpen, setBasketOpen] = useState(false)
  const [basket, setBasket] = useState<Basket>(new Map())
  const [basketResult, setBasketResult] = useState('')
  const selectionAnchor = useRef<string | null>(null)
  const [comparedShots, setComparedShots] = useState<readonly [ViewerItem, ViewerItem] | null>(null)
  const [exportingSelection, setExportingSelection] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  // 游戏信息补全（Steam Web API）：密钥只存本机加密文件，界面只显示"配没配"
  const [steamKey, setSteamKey] = useState<SteamKeyStatusDto | null>(null)
  const [steamKeyInput, setSteamKeyInput] = useState('')
  const [steamBusy, setSteamBusy] = useState(false)
  const [steamNote, setSteamNote] = useState<string | null>(null)

  const [sources, setSources] = useState<RegisteredSourceDto[]>([])
  const [discovered, setDiscovered] = useState<DiscoveredRootDto[]>([])
  const [scanStatus, setScanStatus] = useState<ScanStatusDto | null>(null)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [scanAccounts, setScanAccounts] = useState<string[]>([])
  const [scanSourceId, setScanSourceId] = useState<string | null>(null)

  const [viewer, setViewer] = useState<ViewerItem['id'] | null>(null)
  const loadingPage = useRef<{ token: number; cursor: string } | null>(null)
  const [toast, setToast] = useState('')
  const [remoteState, setRemoteState] = useState<RemoteStateDto | null>(null)
  const [targets, setTargets] = useState<RemoteTargetDto[]>([])
  const [connectForm, setConnectForm] = useState<{
    kind: 'webdav' | 'folder'
    baseUrl: string
    folderPath: string
    username: string
    password: string
  }>({ kind: 'webdav', baseUrl: '', folderPath: '', username: '', password: '' })
  const [connecting, setConnecting] = useState(false)
  /** 远端目录浏览器：连接前先点进去选，省得手拼路径 */
  const [browserOpen, setBrowserOpen] = useState(false)
  const [capabilities, setCapabilities] = useState<CapabilityItemDto[] | null>(null)
  const [diagnostics, setDiagnostics] = useState(false)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [previewState, setPreviewState] = useState<PreviewStatsDto | null>(null)

  /**
   * 请求序号：每次刷新或追加都自增，只有序号仍是最新的响应才允许写入状态。
   * 这样切换筛选/搜索后到达的旧响应会被丢弃，不会把上一个查询的结果混进来。
   */
  const requestToken = useRef(0)
  /** 图片加载失败集合与重试次数，按 IMAGE_FAILURE_KEYS 的键记录（原图与缩略图分开）。 */
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(new Set())
  const [imageAttempts, setImageAttempts] = useState<Record<string, number>>({})
  /** 是否已经成功建立过索引（用于区分"尚未扫描的空库"与"筛选无匹配"）。 */
  const [scannedOnce, setScannedOnce] = useState(false)

  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  const hasApi = getApi() !== null
  const installedParam = installedFilter === 'all' ? null : installedFilter === 'installed'
  const galleryInstalled = gameId ? null : installedParam
  const homeRevision = JSON.stringify([
    homeFocusRevision, sources.map(source => [source.sourceId, source.lastScanAt]), scanStatus?.finishedAt, stats?.assets
  ])
  useEffect(() => {
    try {
      window.localStorage.setItem('ssm.sort.library', sortLibrary)
    } catch {
      // 隐私模式写不进去，忽略
    }
  }, [sortLibrary])
  useEffect(() => {
    try {
      window.localStorage.setItem('ssm.sort.album', sortAlbum)
    } catch {
      // 同上
    }
  }, [sortAlbum])

  /** 游戏库有游玩时间与拍摄时间，相册始终按拍摄时间。 */
  const inGameLibrary = page === 'library' && gameId === null
  const sort = inGameLibrary ? sortLibrary : sortAlbum
  const setSort = (next: string): void => {
    if (inGameLibrary) setSortLibrary(next)
    else setSortAlbum(next)
  }

  const assetSort = sort === 'oldest' ? 'captured-asc' : 'captured-desc'
  const filtered = search.trim().length > 0 || accountFilter !== null || installedFilter !== 'all' || Boolean(dateFrom || dateTo)

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const handle = () => setSystemDark(query.matches)
    query.addEventListener('change', handle)
    return () => query.removeEventListener('change', handle)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
    try {
      localStorage.setItem('ssm-ui-theme', theme)
    } catch {
      /* 偏好无法保存不影响使用。 */
    }
  }, [theme, resolvedTheme])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  const rememberScanState = useCallback(
    (stat: LibraryStatsDto, sourceList: RegisteredSourceDto[]) => {
      if (stat.assets > 0 || sourceList.some((item) => item.lastScanAt !== null)) {
        setScannedOnce(true)
      }
    },
    []
  )

  const refreshMeta = useCallback(async () => {
    if (!hasApi) return
    const [accountList, stat, sourceList, status] = await Promise.all([
      call((api) => api.listAccounts()),
      call((api) => api.getLibraryStats()),
      call((api) => api.listSources()),
      call((api) => api.getScanStatus())
    ])
    setAccounts(accountList)
    setStats(stat)
    setSources(sourceList)
    setScanStatus(status)
    rememberScanState(stat, sourceList)
  }, [hasApi, rememberScanState])

  /** 首屏：账号、统计、来源、扫描状态、本机设置。 */
  useEffect(() => {
    void (async () => {
      if (!hasApi) {
        setLoading(false)
        return
      }
      try {
        const [accountList, stat, sourceList, status, currentSettings] = await Promise.all([
          call((api) => api.listAccounts()),
          call((api) => api.getLibraryStats()),
          call((api) => api.listSources()),
          call((api) => api.getScanStatus()),
          call((api) => api.getSettings())
        ])
        setAccounts(accountList)
        setStats(stat)
        setSources(sourceList)
        setScanStatus(status)
        setSettings(currentSettings)
        rememberScanState(stat, sourceList)
      } catch (error) {
        setLoadError(errorMessage(error))
      }
    })()
  }, [hasApi, rememberScanState])

  /** 扫描进度事件订阅（主进程推送，界面不轮询）。 */
  useEffect(() => {
    const api = getApi()
    if (!api) {
      return
    }
    api.onScanProgress((status) => {
      setScanStatus(status)
      if (!status.running) void refreshMeta().catch(() => {})
    })
    api.onRestoreProgress((status) => {
      if (!status.running && status.phase === 'restoring' && status.restored > 0) {
        void refreshMeta().catch(() => {})
      }
    })
    return () => { api.offScanProgress(); api.offRestoreProgress() }
  }, [refreshMeta])

  /**
   * 预览就绪事件：这张图之前可能因为还没有预览而回退到原图，
   * 现在换成清晰且更轻的预览（只触发一次，因为预览只会生成一次）。
   */
  useEffect(() => {
    const api = getApi()
    if (!api) return
    api.onPreviewReady((payload: { assetId: string; size: 'preview' | 'mini' }) => {
      const key =
        payload.size === 'mini'
          ? IMAGE_FAILURE_KEYS.thumbnail(payload.assetId)
          : IMAGE_FAILURE_KEYS.original(payload.assetId)
      setImageAttempts((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }))
      setFailedImages((current) => withoutFailedImage(current, key))
    })
    return () => api.offPreviewReady()
  }, [])

  const refreshRemoteState = useCallback(async () => {
    if (!hasApi) return
    try {
      const [state, list] = await Promise.all([
        call((api) => api.getRemoteState()),
        call((api) => api.listRemoteTargets())
      ])
      setRemoteState(state)
      setTargets(list)
    } catch {
      /* 远端状态读取失败不影响其它功能 */
    }
  }, [hasApi])

  useEffect(() => {
    void refreshRemoteState()
  }, [refreshRemoteState])


  const refreshPreviewState = useCallback(async () => {
    if (!hasApi) return
    try {
      setPreviewState(await call((api) => api.getPreviewStats()))
    } catch {
      /* 预览统计读取失败不影响其它功能 */
    }
  }, [hasApi])

  useEffect(() => {
    void refreshPreviewState()
    // 浏览过程中预览会在后台补齐，定期刷新统计
    const timer = setInterval(() => void refreshPreviewState(), 20_000)
    return () => clearInterval(timer)
  }, [refreshPreviewState])

  /** 更新本机设置；部分字段需要主进程同步调整运行状态（如开机自启）。 */
  const refreshSteamKey = useCallback(async () => {
    if (!hasApi) return
    try {
      setSteamKey(await call((api) => api.getSteamKeyStatus()))
    } catch {
      /* 读不到不影响其它功能 */
    }
  }, [hasApi])

  useEffect(() => {
    void refreshSteamKey()
  }, [refreshSteamKey])

  /** 保存或清除密钥后刷新状态。 */
  /** value 不传时保存输入框里的值；传空串表示清除已保存的密钥 */
  const saveSteamKey = async (value: string = steamKeyInput.trim()) => {
    setSteamBusy(true)
    setSteamNote(null)
    try {
      const next = await call((api) => api.saveSteamApiKey(value))
      setSteamKey(next)
      setSteamKeyInput('')
      setSteamNote(next?.configured ? '已保存到本机加密存储' : '已清除密钥')
    } catch (error) {
      setSteamNote(errorMessage(error))
    } finally {
      setSteamBusy(false)
    }
  }

  /** 联网抓商店应用目录，把缺失的游戏名补上。 */
  const runCompleteNames = async () => {
    setSteamBusy(true)
    setSteamNote(null)
    try {
      const result = await call((api) => api.completeGameNames())
      if (result?.error) {
        setSteamNote(`补全失败：${result.error}`)
      } else if (result) {
        setSteamNote(
          `抓取 ${result.fetched} 条名称，写入本地缓存 ${result.written} 条，补全 ${result.updated} 款游戏`
        )
      }
      await refreshSteamKey()
      void refreshLibrary()
    } catch (error) {
      setSteamNote(errorMessage(error))
    } finally {
      setSteamBusy(false)
    }
  }

  const patchSettings = async (patch: Partial<Settings>) => {
    try {
      setSettings(await call((api) => api.updateSettings(patch)))
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const galleryQuery = useMemo<ListAssetsPayload>(() => ({
    gameKey: gameId,
    query: search,
    installed: galleryInstalled,
    accountKey: accountFilter,
    sort: assetSort,
    capturedFrom: dateFrom || undefined,
    capturedTo: dateTo || undefined,
    limit: PAGE_SIZE
  }), [gameId, search, galleryInstalled, accountFilter, assetSort, dateFrom, dateTo])
  const activeGalleryQuery = inGameLibrary ? null : galleryQuery
  const loadedGalleryQuery = useRef<typeof galleryQuery | null>(null)

  useLayoutEffect(() => {
    // 查询条件改变后，旧游标和仍在执行的请求立即失效。
    requestToken.current += 1
  }, [page, activeGalleryQuery, accountFilter])

  const refreshLibrary = useCallback(async () => {
    if (!hasApi || (page !== 'library' && page !== 'all')) return
    const token = requestToken.current + 1
    requestToken.current = token

    setLoading(true)
    setLoadError(null)
    setLoadMoreError(null)
    setLoadingMore(false)

    try {
      if (!activeGalleryQuery) {
        const catalog = await call(api => api.listManagedGames({ accountKey: accountFilter }))
        if (token !== requestToken.current) return
        setGames(catalog.games)
        setManagedAccounts(catalog.accounts)
        setCatalogAccountKey(accountFilter)
        setAssets([])
        setNextCursor(null)
      } else {
        const result = await call(api => api.listAssets(activeGalleryQuery))
        if (token !== requestToken.current) return
        // 新查询用返回结果整体替换，不做追加
        loadedGalleryQuery.current = activeGalleryQuery
        setAssets([...result.items])
        setNextCursor(result.nextCursor)
      }
    } catch (error) {
      if (token !== requestToken.current) return
      setLoadError(errorMessage(error))
    } finally {
      if (token === requestToken.current) {
        setLoading(false)
      }
    }
  }, [hasApi, page, activeGalleryQuery, accountFilter])

  useEffect(() => {
    const timer = setTimeout(() => {
      void refreshLibrary()
    }, 220)
    return () => clearTimeout(timer)
  }, [refreshLibrary])

  useEffect(() => {
    if (!hasApi || (page !== 'home' && !inGameLibrary)) return
    let lastRefresh = performance.now()
    const refreshOnFocus = () => {
      const now = performance.now()
      if (now - lastRefresh < 800) return
      lastRefresh = now
      if (page === 'home') setHomeFocusRevision(current => current + 1)
      else void refreshLibrary()
    }
    window.addEventListener('focus', refreshOnFocus)
    return () => window.removeEventListener('focus', refreshOnFocus)
  }, [hasApi, inGameLibrary, page, refreshLibrary])

  /**
   * 追加下一页。
   *
   * 三处保护：loadingMore 阻止并发、请求序号丢弃过期响应、按 assetId 去重。
   */
  const loadMore = useCallback(async () => {
    if (!nextCursor || !hasApi || loadingMore || loading || loadedGalleryQuery.current !== galleryQuery) return

    const token = requestToken.current
    const cursor = nextCursor
    if (loadingPage.current?.token === token && loadingPage.current.cursor === cursor) return
    const request = { token, cursor }
    loadingPage.current = request
    setLoadingMore(true)
    setLoadMoreError(null)

    try {
      const result = await call((api) =>
        api.listAssets({ ...galleryQuery, cursor })
      )
      if (token !== requestToken.current) return
      setAssets((current) => mergeAssetPages(current, result.items))
      setNextCursor(result.nextCursor)
    } catch (error) {
      if (token !== requestToken.current) return
      setLoadMoreError(errorMessage(error))
    } finally {
      if (loadingPage.current === request) loadingPage.current = null
      if (token === requestToken.current) {
        setLoadingMore(false)
      }
    }
  }, [nextCursor, galleryQuery, hasApi, loading, loadingMore])

  /**
   * 滚动到底自动加载下一页。
   *
   * 用滚动监听而不是 IntersectionObserver：后台/最小化时 Chromium 会限制（甚至不派发）
   * IntersectionObserver 回调，而滚动监听仍然可靠。捕获阶段监听可以同时收到内层滚动容器的滚动。
   * loadMore 自身有并发保护，重复调用是安全的。
   */
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRef = useRef(loadMore)
  useEffect(() => {
    loadMoreRef.current = loadMore
  }, [loadMore])
  useEffect(() => {
    if (!nextCursor) {
      return
    }
    const check = () => {
      const node = loadMoreSentinelRef.current
      if (!node) {
        return
      }
      if (loadedGalleryQuery.current !== galleryQuery) return
      const rect = node.getBoundingClientRect()
      if (rect.top - window.innerHeight < 600) {
        void loadMoreRef.current()
      }
    }
    check()
    window.addEventListener('scroll', check, { capture: true, passive: true })
    window.addEventListener('resize', check)
    return () => {
      window.removeEventListener('scroll', check, { capture: true })
      window.removeEventListener('resize', check)
    }
  }, [galleryQuery, nextCursor, loading])

  useEffect(() => {
    selectionAnchor.current = null
    setSelection(new Set())
    setSelecting(false)
    setComparedShots(null)
  }, [page, gameVideoKind, galleryQuery])

  const navigate = (next: Page) => {
    setPage(next)
    setSelectedGame(null)
    setGameMedia('screenshot')
    setSearch('')
    setDateFrom('')
    setDateTo('')
    setViewer(null)
    if (page !== next || gameId !== null) {
      setAssets([])
      setNextCursor(null)
      setLoading(true)
      setLoadError(null)
    }
    if (next === 'clips') setRecordingKind('clip')
    // 排序按各自记忆保留，不再每次重置
    setDiagnostics(false)
    window.scrollTo(0, 0)
  }

  const openGame = (game: ManagedGameDto) => {
    if (page === 'home') {
      setPage('library')
      setAccountFilter(null)
      setInstalledFilter('all')
    }
    setSelectedGame(game)
    setGameMedia('screenshot')
    setSearch('')
    setAssets([])
    setNextCursor(null)
    setLoading(true)
    setLoadError(null)
    window.scrollTo(0, 0)
  }

  const launchGame = async (game: ManagedGameDto) => {
    const { appId } = game
    if (!game.canLaunch || !appId || launchingAppId !== null) return
    setLaunchingAppId(appId)
    try {
      await call(api => api.launchSteamGame({ appId }))
      setToast(`已请求 Steam 启动 ${game.name}。`)
    } catch (error) {
      setToast(errorMessage(error))
    } finally {
      setLaunchingAppId(null)
    }
  }

  const markImageFailed = useCallback((key: string) => {
    setFailedImages((current) => withFailedImage(current, key))
  }, [])

  const retryImage = useCallback((key: string) => {
    setFailedImages((current) => withoutFailedImage(current, key))
    setImageAttempts((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }))
  }, [])

  const imageSrc = useCallback(
    (key: string, base: string) => withRetryToken(base, imageAttempts[key] ?? 0),
    [imageAttempts]
  )

  const visibleGames = useMemo(() => {
    if (catalogAccountKey !== accountFilter) return []
    const query = search.trim().toLowerCase()
    const byName = (a: ManagedGameDto, b: ManagedGameDto) => a.name.localeCompare(b.name, 'zh-CN')
    const byCapture = (a: ManagedGameDto, b: ManagedGameDto) =>
      dateOrder(b.latestCapturedAt) - dateOrder(a.latestCapturedAt) || byName(a, b)
    return games
      .filter(game => (installedParam === null || (game.installed === installedParam && game.kind !== 'image-folder')) &&
        (!query || game.name.toLowerCase().includes(query) || game.gameKey.toLowerCase().includes(query)))
      .sort(sort === 'name' ? byName : (a, b) =>
        (sort === 'played' ? dateOrder(b.lastPlayedAt) - dateOrder(a.lastPlayedAt) : 0) || byCapture(a, b))
  }, [accountFilter, catalogAccountKey, games, installedParam, search, sort])
  const sortOptions = useMemo(
    () =>
      page === 'library' && !gameId
        ? [
            { value: 'played', label: '最近游玩' },
            { value: 'recent', label: '最近拍摄' },
            { value: 'name', label: '游戏名称' }
          ]
        : [
            { value: 'recent', label: '最近拍摄' },
            { value: 'oldest', label: '最早拍摄' }
          ],
    [page, gameId]
  )

  const viewerItems = useMemo(() => assets.map(toViewerItem), [assets])
  const comparison = selection.size === 2 ? viewerItems.filter(shot => shot.available && selection.has(shot.id)) : []
  const refreshViewerAsset = useCallback((assetId: string) => {
    void call((api) => api.getAsset({ assetId })).then((asset) => {
      setAssets((current) => current.map((item) => item.assetId === assetId ? asset : item))
    }).catch(() => {})
  }, [])
  const accountOptions = useMemo(() => {
    const options = new Map(managedAccounts.map(item => [item.accountKey, item.label]))
    for (const item of accounts) {
      if (item.displayName || !options.has(item.accountKey)) {
        options.set(item.accountKey, accountLabel(item.accountKey, item.displayName))
      }
    }
    return Array.from(options, ([key, label]) => ({ key, label }))
  }, [accounts, managedAccounts])

  const openSources = async () => {
    setSourcesOpen(true)
    if (!hasApi) return
    try {
      const [roots, sourceList] = await Promise.all([
        call((api) => api.discoverSources()),
        call((api) => api.listSources())
      ])
      setDiscovered(roots)
      setSources(sourceList)
      const first = sourceList[0]
      if (first) {
        setScanSourceId((current) => current ?? first.sourceId)
      }
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const addSource = async (paths?: string[], kind?: 'image-folder') => {
    try {
      const next = await call((api) => api.addSource({ paths, kind }))
      const added = next.find((source) => !sources.some((old) => old.sourceId === source.sourceId))
      setSources(next)
      const roots = await call((api) => api.discoverSources())
      setDiscovered(roots)
      if (added) {
        setScanSourceId(added.sourceId)
        setScanAccounts([])
        setToast('已登记来源，可以开始扫描。')
      } else if (next[0] && !scanSourceId) {
        setScanSourceId(next[0].sourceId)
      }
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const removeSource = async (sourceId: string) => {
    try {
      const next = await call((api) => api.removeSource({ sourceId }))
      setSources(next)
      if (scanSourceId === sourceId) {
        setScanSourceId(next[0]?.sourceId ?? null)
      }
      setToast('已移除来源登记；索引中已有的资产会显示为原图缺失。')
      await refreshMeta()
      await refreshLibrary()
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const startScan = async () => {
    if (!scanSourceId) {
      setToast('请先选择要扫描的来源。')
      return
    }
    setToast('扫描已开始，可以继续浏览界面。')
    try {
      const summary = await call((api) =>
        api.startScan({ sourceId: scanSourceId, accountIds: scanAccounts })
      )
      setToast(
        `扫描完成：来源文件 ${summary.sourceFiles}，新增资产 ${summary.createdAssets}，缺失 ${summary.missingMarked}，失败 ${summary.failures}，耗时 ${(summary.durationMs / 1000).toFixed(1)} 秒${summary.cancelled ? '（已取消）' : ''}。`
      )
      await refreshMeta()
      await refreshLibrary()
    } catch (error) {
      setToast(errorMessage(error))
      await refreshMeta()
    }
  }

  const cancelScan = async () => {
    try {
      const status = await call((api) => api.cancelScan())
      setScanStatus(status)
      setToast('已请求取消，扫描会在当前文件处理完后停止。')
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const pickRemoteFolder = async () => {
    try {
      const picked = await call((api) => api.pickRemoteFolder())
      if (picked) {
        setConnectForm((current) => ({ ...current, folderPath: picked }))
      }
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const connectRemoteAction = async () => {
    setConnecting(true)
    try {
      const result = await call((api) =>
        api.connectRemote(
          connectForm.kind === 'folder'
            ? { kind: 'folder', folderPath: connectForm.folderPath }
            : {
                kind: 'webdav',
                baseUrl: connectForm.baseUrl,
                username: connectForm.username,
                password: connectForm.password
              }
        )
      )
      setCapabilities([...result.capabilities])
      setConnectForm((current) => ({ ...current, password: '' }))
      const target = result.kind === 'folder' ? '目录' : 'WebDAV'
      setToast(
        result.capabilities.every((item) => item.ok)
          ? `已连接${target} ${result.baseUrl}。`
          : `已连接${target}，但有 ${result.capabilities.filter((item) => !item.ok).length} 项能力测试未通过。`
      )
      await refreshRemoteState()
    } catch (error) {
      setCapabilities(null)
      setToast(errorMessage(error))
    } finally {
      setConnecting(false)
    }
  }

  const removeTarget = async (remoteId: string) => {
    try {
      await call((api) => api.disconnectRemote({ remoteId }))
      await refreshRemoteState()
      setToast('已移除这个备份地址，远端已有的备份不受影响。')
    } catch (error) {
      setToast(errorMessage(error))
    }
  }

  const disconnectRemoteAction = async () => {
    try {
      setRemoteState(await call((api) => api.disconnectRemote()))
      setCapabilities(null)
      setToast('已断开远端存储，并删除本机保存的凭据。')
      await refreshRemoteState()
    } catch (error) {
      setToast(errorMessage(error))
    }
  }





  const [appVersion, setAppVersion] = useState('—')
  const [updateState, setUpdateState] = useState<UpdateStateDto | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)

  /** 版本号取自主进程（app.getVersion()），渲染层不硬编码。 */
  useEffect(() => {
    const api = getApi()
    if (!api) return
    void call((instance) => instance.getAppInfo())
      .then((info) => setAppVersion(info.version))
      .catch(() => undefined)
  }, [])

  /** 更新状态由主进程推送（检查、下载进度、下载完成都会推）。 */
  useEffect(() => {
    const api = getApi()
    if (!api) return
    void call((instance) => instance.getUpdateState())
      .then((state) => setUpdateState(state))
      .catch(() => undefined)
    api.onUpdateProgress((state) => setUpdateState(state))
    return () => api.offUpdateProgress()
  }, [])

  const runUpdateAction = async (
    action: 'checkForUpdates' | 'downloadUpdate'
  ): Promise<void> => {
    setUpdateBusy(true)
    try {
      const state = await call((api) => api[action]())
      setUpdateState(state)
      if (state.phase === 'up-to-date') setToast('已是最新版本。')
      if (state.phase === 'error') setToast(state.errorMessage ?? '检查更新失败')
    } catch (error) {
      setToast(errorMessage(error))
    } finally {
      setUpdateBusy(false)
    }
  }

  const installUpdate = async (): Promise<void> => {
    try {
      await call((api) => api.installUpdate())
      setToast('正在重启并安装新版本…')
    } catch (error) {
      setToast(errorMessage(error))
    }
  }




  const remoteConnected = remoteState?.connected === true

  /**
   * 首页清单：把「登记来源 → 有索引 → 选图库并归档 → 连远端」这条链摊开，
   * 只把下一步做成按钮。全部完成时整个清单不显示。
   */
  const setupSteps: SetupStep[] = [
    {
      id: 'sources',
      title: '登记 Steam 截图来源',
      detail: sources.length > 0 ? `已登记 ${sources.length} 个来源` : '告诉应用 Steam 装在哪、截图存在哪',
      done: sources.length > 0,
      actionLabel: '添加来源',
      action: () => void openSources()
    },
    {
      id: 'index',
      title: '扫描一次，建立索引',
      detail:
        (stats?.assets ?? 0) > 0 ? `索引里已有 ${stats?.assets ?? 0} 张截图` : '扫描只读取来源，不改动任何文件',
      done: (stats?.assets ?? 0) > 0,
      actionLabel: '开始扫描',
      action: () => void openSources()
    },
    {
      id: 'remote',
      title: '配置备份地址',
      detail:
        targets.length > 0
          ? `${targets.length} 个地址 · 已备份 ${targets.reduce((sum, target) => sum + target.verified, 0)} 张`
          : '本机盘、NAS 共享或 WebDAV 都行，可以配多个',
      done: targets.length > 0 && targets.every((target) => target.pending === 0),
      actionLabel: '去设置',
      action: () => setPage('settings')
    }
  ]

  const selectedScanSource = sources.find((source) => source.sourceId === scanSourceId) ?? null
  const scanRunning = scanStatus?.running === true
  const scanProgressLabel = scanStatus
    ? scanStatus.total === null
      ? `正在统计文件（已发现 ${scanStatus.processed}）`
      : `${scanStatus.processed} / ${scanStatus.total}`
    : ''

  const itemCount = page === 'library' && !gameId ? visibleGames.length : viewerItems.length
  const viewState = resolveLibraryViewState({
    hasApi,
    loading: loading || (inGameLibrary && catalogAccountKey !== accountFilter && !loadError),
    error: loadError,
    itemCount,
    hasAnyIndex: scannedOnce || (inGameLibrary && (games.length > 0 || managedAccounts.length > 0)),
    filtered
  })

  /** 错误时若已有旧结果，仍然渲染列表，与横幅里"保留上一次结果"的说明保持一致。 */
  const listVisible = viewState === 'ready' || (viewState === 'error' && itemCount > 0)

  const clearFilters = () => {
    setSearch('')
    setDateFrom('')
    setDateTo('')
    setAccountFilter(null)
    setInstalledFilter('all')
  }

  const updateBasket = (next: Basket) => {
    setBasket(next)
    setBasketResult('')
  }

  const addSelection = () => {
    const next = addPhotos(basket, viewerItems.filter(item => selection.has(item.id)))
    const count = next.size - basket.size
    updateBasket(next)
    setToast(count ? `已加入 ${count} 张，选片篮共 ${next.size} 张` : '已选的截图都在选片篮中')
    setSelecting(false)
    setSelection(new Set())
    selectionAnchor.current = null
  }

  const exportSelection = async (fromBasket = false) => {
    setExportingSelection(true)
    if (fromBasket) setBasketResult('')
    try {
      const message = await exportPhotos(
        fromBasket ? [...basket.keys()] : [...selection],
        () => call((api) => api.pickExportDir()),
        (input) => call((api) => api.startExport(input))
      )
      if (fromBasket) setBasketResult(message)
      else if (message) setToast(message)
    } finally {
      setExportingSelection(false)
    }
  }

  /** 查询失败时的错误区：独立于列表，明确说明旧结果是否保留，并提供重试。 */
  const errorBanner = loadError ? (
    <div className="error-banner" role="alert">
      <WarningCircleIcon size={22} />
      <div>
        <strong>查询失败</strong>
        <p>{loadError}</p>
        <p className="muted small">
          {itemCount > 0
            ? '下方仍显示上一次成功加载的结果，可能与你当前的筛选条件不一致。'
            : '当前没有可显示的结果。'}
        </p>
      </div>
      <button onClick={() => void refreshLibrary()}>
        <ArrowClockwiseIcon size={16} />
        重试
      </button>
    </div>
  ) : null

  const emptyBlock =
    viewState === 'no-api' ? (
      <div className="empty-state">
        <DesktopIcon size={42} weight="light" />
        <h2>需要桌面环境</h2>
        <p>浏览器预览没有桌面接口，截图索引不可用。</p>
      </div>
    ) : viewState === 'loading' ? (
      <div className="empty-state">
        <ArrowsClockwiseIcon size={42} weight="light" />
        <h2>{inGameLibrary ? '正在读取游戏库' : '正在读取索引'}</h2>
        <p>{inGameLibrary ? '正在加载本机 Steam 游戏与截图索引。' : '正在加载本机截图索引。'}</p>
      </div>
    ) : viewState === 'error' ? (
      <div className="empty-state">
        <WarningCircleIcon size={42} weight="light" />
        <h2>查询失败</h2>
        <p>{loadError ?? '无法读取截图索引。'}</p>
        <button onClick={() => void refreshLibrary()}>
          <ArrowClockwiseIcon size={16} />
          重试
        </button>
      </div>
    ) : viewState === 'empty-filtered' ? (
      <div className="empty-state">
        <MagnifyingGlassIcon size={42} weight="light" />
        <h2>当前筛选没有匹配结果</h2>
        <p>可以调整搜索或筛选条件。</p>
        <button onClick={clearFilters}>清除筛选</button>
      </div>
    ) : viewState === 'empty-scanned' ? (
      <div className="empty-state">
        <HardDrivesIcon size={42} weight="light" />
        <h2>{inGameLibrary ? '游戏库目前没有内容' : '索引里目前没有截图'}</h2>
        <p>{inGameLibrary ? '可以在数据来源中检查 Steam 目录和截图文件夹。' : '可以重新扫描，或检查来源目录是否仍然可用。'}</p>
        {hasApi ? <button onClick={() => void openSources()}>打开数据来源</button> : null}
      </div>
    ) : (
      <div className="empty-state">
        <HardDrivesIcon size={42} weight="light" />
        <h2>还没有建立索引</h2>
        <p>登记 Steam 目录或普通截图文件夹，扫描后即可在这里查看。</p>
        {hasApi ? <button onClick={() => void openSources()}>打开数据来源</button> : null}
      </div>
    )

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <ImagesIcon size={26} weight="duotone" />
          </span>
          <div>
            <strong>拾光</strong>
            <span>STEAM SCREENSHOTS</span>
          </div>
        </div>
        <QuickSearch
          account={accountFilter}
          actions={[
            ...nav.map(item => ({ title: item.title, keywords: item.id === 'sync' ? '备份 恢复 写回' : item.id, run: () => navigate(item.id) })),
            { title: '选片篮', keywords: '批量导出', run: () => setBasketOpen(true) },
            { title: '设置', run: () => navigate('settings') }
          ]}
          onGame={game => {
            if (page === 'library' && gameId === game.gameKey) {
              setGameMedia('screenshot')
              return
            }
            navigate('library')
            setSelectedGame(game)
          }}
        />
        <div className="sidebar-label">我的收藏</div>
        <nav aria-label="主导航">
          {nav.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${page === item.id ? 'active' : ''}`}
              onClick={() => navigate(item.id)}
              title={item.title}
              aria-current={page === item.id ? 'page' : undefined}
            >
              <item.icon size={21} weight={page === item.id ? 'fill' : 'regular'} />
              <span>{item.title}</span>
              {item.id === 'all' && <small>{stats?.assets ?? 0}</small>}
            </button>
          ))}
          <button className="nav-item basket-nav" title={`选片篮 · ${basket.size} 张`} onClick={() => setBasketOpen(true)}>
            <BasketIcon size={21} weight={basket.size ? 'fill' : 'regular'} />
            <span>选片篮</span><small>{basket.size}</small>
          </button>
        </nav>
        <div className="sidebar-bottom">
          <button className="storage-card" onClick={() => navigate('settings')}>
            <CloudArrowUpIcon size={23} />
            <div>
              <strong>让回忆多一份备份</strong>
              <span>连接你的 WebDAV 存储</span>
            </div>
            <CaretRightIcon size={15} />
          </button>
          <button
            className={`nav-item ${page === 'settings' ? 'active' : ''}`}
            onClick={() => navigate('settings')}
            title="设置"
          >
            <GearSixIcon size={21} />
            <span>设置</span>
          </button>
          <div className="sidebar-foot">
            <div className="theme-switch" aria-label="主题">
              <button
                aria-label="日间模式"
                aria-pressed={resolvedTheme === 'light'}
                className={resolvedTheme === 'light' ? 'active' : ''}
                onClick={() => setTheme('light')}
              >
                <SunIcon size={18} />
              </button>
              <button
                aria-label="夜间模式"
                aria-pressed={resolvedTheme === 'dark'}
                className={resolvedTheme === 'dark' ? 'active' : ''}
                onClick={() => setTheme('dark')}
              >
                <MoonIcon size={18} />
              </button>
            </div>
            <span className="preview-tag">本地索引</span>
          </div>
        </div>
      </aside>
      <main className="main-content">
        <header className="page-header">
          <div>
            {selectedGame && (
              <button
                className="back-link"
                onClick={() => navigate('library')}
              >
                <ArrowLeftIcon size={16} />
                游戏库
              </button>
            )}
            <h1>
              {selectedGame?.name ??
                {
                  home: '首页',
                  library: '游戏库',
                  all: '全部截图',
                  clips: 'Steam 录像',
                  sync: '同步中心',
                  settings: '设置'
                }[page]}
            </h1>
            {page !== 'home' && <p>
              {selectedGame
                ? `${selectedGame.assetCount} 张截图 · ${formatBytes(selectedGame.bytes)} · ${selectedGame.appKeyLabel}`
                : {
                    library: `${visibleGames.length} 款游戏 · ${visibleGames.reduce((count, game) => count + game.assetCount, 0)} 张截图`,
                    all: '每一个值得留下的瞬间。',
                    clips: '播放已保存剪辑，或从后台录像选段导出。',
                    sync: '让珍贵的画面，在每台设备上延续。',
                    settings: '按你的习惯，安放每一份回忆。'
                  }[page]}
            </p>}
            {selectedGame && selectedGame.kind !== 'image-folder' && <div className="game-detail-actions">
              {selectedGame.canLaunch && <button className="primary" disabled={launchingAppId !== null}
                onClick={() => void launchGame(selectedGame)}>
                <PlayIcon size={16} weight="fill" /> {launchingAppId === selectedGame.appId ? '正在打开 Steam…' : '启动游戏'}
              </button>}
              <span className="muted">{formatGameActivity(selectedGame)}</span>
            </div>}
          </div>
          {(page === 'home' || page === 'library' || page === 'all') && (
            <button className="primary" onClick={() => void openSources()}>
              <PlusIcon size={19} />
              数据来源
            </button>
          )}
        </header>


        {page === 'home' && <Home revision={homeRevision} previewVersions={imageAttempts} launchingAppId={launchingAppId}
          onLaunch={game => void launchGame(game)} onOpenGame={openGame} onOpenLibrary={() => navigate('library')}
          onOpenSources={() => void openSources()} onOpenScreenshots={() => {
            navigate('all')
            setAccountFilter(null)
            setInstalledFilter('all')
          }} onOpenVideos={kind => {
            navigate('clips')
            setRecordingKind(kind)
          }} />}

        {inGameLibrary && !games.length && <SetupChecklist steps={setupSteps} />}

        {gameAppId && (
          <div className="tabs game-detail-media-tabs" role="group" aria-label="游戏媒体">
            {GAME_MEDIA_OPTIONS.map(({ kind, label }) => (
              <button
                key={kind}
                type="button"
                className={gameMedia === kind ? 'active' : ''}
                aria-pressed={gameMedia === kind}
                onClick={() => setGameMedia(kind)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {gameAppId && gameVideoKind && (
          <SteamClips
            key={gameVideoKind}
            initialKind={gameVideoKind}
            scope={gameAccountId === undefined ? { gameId: gameAppId } : { gameId: gameAppId, accountId: gameAccountId }}
          />
        )}

        {(page === 'library' || page === 'all') && !gameVideoKind && (
          <>
            <div className="library-toolbar">
              <div className="tabs" aria-label="筛选">
                {page === 'library' && !gameId ? (
                  <>
                    {(
                      [
                        { id: 'all', title: '全部游戏' },
                        { id: 'installed', title: '已安装' },
                        { id: 'uninstalled', title: '已卸载' }
                      ] as const
                    ).map((item) => {
                      const active = installedFilter === item.id && accountFilter !== IMAGE_FOLDER_ACCOUNT_KEY
                      return (
                        <button
                          key={item.id}
                          className={active ? 'active' : ''}
                          aria-pressed={active}
                          onClick={() => {
                            setInstalledFilter(item.id)
                            if (accountFilter === IMAGE_FOLDER_ACCOUNT_KEY) setAccountFilter(null)
                          }}
                        >
                          {item.title}
                          {item.id === 'all' && <small>{games.length}</small>}
                        </button>
                      )
                    })}
                    {accountOptions.map((option) => (
                      <button
                        key={option.key}
                        className={accountFilter === option.key ? 'active' : ''}
                        aria-pressed={accountFilter === option.key}
                        onClick={() => {
                          if (option.key === IMAGE_FOLDER_ACCOUNT_KEY) setInstalledFilter('all')
                          setAccountFilter(current => current === option.key ? null : option.key)
                        }}
                        title={option.key}
                      >
                        {option.label}
                      </button>
                    ))}
                  </>
                ) : (
                  <span className="muted">{assets.length} 张截图</span>
                )}
              </div>
              <div className="search-control">
                <MagnifyingGlassIcon size={18} />
                <input
                  aria-label="搜索游戏或截图"
                  placeholder={page === 'library' && !gameId ? '搜索游戏…' : '搜索截图…'}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <button
                    aria-label="清除搜索"
                    className="icon-button"
                    onClick={() => setSearch('')}
                  >
                    <XIcon size={15} />
                  </button>
                )}
              </div>
            </div>
            {!inGameLibrary && (
              <div className="library-toolbar gallery-actions">
                <div className="actions">
                  <label>起始日期 <input type="date" aria-label="拍摄起始日期" value={dateFrom} max={dateTo || undefined}
                    onChange={(event) => setDateFrom(event.target.value)} /></label>
                  <label>结束日期 <input type="date" aria-label="拍摄结束日期" value={dateTo} min={dateFrom || undefined}
                    onChange={(event) => setDateTo(event.target.value)} /></label>
                  {(dateFrom || dateTo) && <button onClick={() => { setDateFrom(''); setDateTo('') }}>清除日期</button>}
                </div>
                <div className="actions">
                  {selecting && <>
                    <span className="gallery-selection-tip">按住 Shift 连选</span>
                    <button disabled={loading || assets.length === 0 || loadedGalleryQuery.current !== galleryQuery}
                      onClick={() => {
                        selectionAnchor.current = null
                        setSelection(new Set(assets.filter(asset => asset.available).map(asset => asset.assetId)))
                      }}>
                      选中已加载
                    </button>
                    <button disabled={comparison.length !== 2 || loadedGalleryQuery.current !== galleryQuery}
                      onClick={() => {
                        const [first, second] = comparison
                        if (first && second) setComparedShots([first, second])
                      }}>对比两张</button>
                    <button disabled={!selection.size || loadedGalleryQuery.current !== galleryQuery} onClick={addSelection}>
                      <BasketIcon size={17} />加入选片篮
                    </button>
                    <button className="primary" disabled={selection.size === 0 || exportingSelection || loadedGalleryQuery.current !== galleryQuery}
                      onClick={() => void exportSelection()}>
                      {exportingSelection ? '导出中…' : `导出 ${selection.size} 张`}
                    </button>
                  </>}
                  <button aria-pressed={selecting} onClick={() => {
                    selectionAnchor.current = null
                    setSelecting(!selecting)
                    setSelection(new Set())
                  }}>{selecting ? '取消多选' : '多选'}</button>
                </div>
              </div>
            )}
            <div className="result-toolbar">
              <span>
                {!inGameLibrary && (selectedGame
                  ? (selectedGame.kind === 'image-folder' ? '截图文件夹' : '游戏相册')
                  : '所有游戏的截图')}
              </span>
              <div className="sort-label" ref={sortMenuRef}>
                <span>排序</span>
                <button
                  type="button"
                  className={`sort-trigger${sortMenuOpen ? ' open' : ''}`}
                  aria-haspopup="listbox"
                  aria-expanded={sortMenuOpen}
                  aria-label="排序"
                  onClick={() => setSortMenuOpen((open) => !open)}
                >
                  <span>{sortOptions.find((option) => option.value === sort)?.label ?? sortOptions[0]?.label}</span>
                  <CaretDownIcon size={13} />
                </button>
                {sortMenuOpen ? (
                  <div className="sort-menu" role="listbox" aria-label="排序">
                    {sortOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={sort === option.value}
                        className={`sort-menu-item${sort === option.value ? ' active' : ''}`}
                        onClick={() => {
                          setSort(option.value)
                          setSortMenuOpen(false)
                        }}
                      >
                        <span>{option.label}</span>
                        {sort === option.value ? <CheckIcon size={14} /> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>

            {errorBanner}

            {listVisible && page === 'library' && !gameId ? (
              <div className="game-grid">
                {visibleGames.map((entry) => {
                  const game = toGameCard(entry)
                  const coverKey = IMAGE_FAILURE_KEYS.cover(`${game.key}:${game.coverUrl ?? ''}`)
                  const coverFailed = failedImages.has(coverKey)
                  const coverUnavailable = !game.coverUrl || coverFailed
                  return (
                    <div className="game-card" key={game.key}>
                      {/* 进入相册是卡片主体按钮；重试是并列按钮，不嵌套在按钮里 */}
                      <button
                        className="card-main"
                        onClick={() => openGame(entry)}
                      >
                        <div className="card-image">
                          {coverUnavailable ? (
                            <div className="card-missing">
                              <ImagesIcon size={20} weight="light" />
                              <span>{coverFailed ? '封面加载失败' : '暂无封面'}</span>
                            </div>
                          ) : (
                            <img
                              src={imageSrc(coverKey, game.coverUrl!)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={() => markImageFailed(coverKey)}
                            />
                          )}
                          {game.assetCount > 0 && <span className="image-count">
                            <ImagesIcon size={14} />
                            {game.assetCount} 张
                          </span>}
                          <span className="card-open">
                            <ArrowRightIcon size={20} />
                          </span>
                        </div>
                        <div className="card-body managed-card-body">
                          <div className="managed-card-heading">
                            <h2>{game.name}</h2>
                            {game.kind !== 'image-folder' && <span className="managed-card-status" data-installed={game.installed}>
                              {game.installed ? '已安装' : '已卸载'}
                            </span>}
                          </div>
                          <p>{game.kind === 'image-folder' ? `${game.keyLabel} · ${game.bytesLabel}` : formatGameActivity(entry)}</p>
                        </div>
                      </button>
                      {coverFailed && game.coverUrl ? (
                        <div className="card-actions">
                          <button className="card-retry" onClick={() => retryImage(coverKey)}>
                            <ArrowClockwiseIcon size={14} />
                            重新加载封面
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : listVisible ? (
              <>
                <div className="shot-grid">
                  {viewerItems.map((shot) => {
                    const originalKey = IMAGE_FAILURE_KEYS.original(shot.id)
                    const originalFailed = failedImages.has(originalKey)
                    const unavailable = isAssetUnavailable(shot.available, originalFailed)
                    return (
                      <div className="shot-card" key={shot.id}>
                        {/* 打开大图是卡片主体按钮；重试是并列按钮，不嵌套在按钮里 */}
                        <button
                          className="card-main"
                          disabled={selecting && (!shot.available || loadedGalleryQuery.current !== galleryQuery)}
                          aria-pressed={selecting ? selection.has(shot.id) : undefined}
                          onClick={event => {
                            if (!selecting) { setViewer(shot.id); return }
                            const anchor = event.shiftKey ? selectionAnchor.current : null
                            if (!anchor || !assets.some(asset => asset.assetId === anchor)) selectionAnchor.current = shot.id
                            setSelection(current => selectGalleryAssets(assets, current, shot.id, anchor))
                          }}
                        >
                          <div className="card-image">
                            {unavailable ? (
                              <div className="card-missing">
                                <WarningCircleIcon size={20} weight="light" />
                                <span>{shot.backedUp ? '打开后从备份取回' : '原图不可用'}</span>
                              </div>
                            ) : (
                              <img
                                src={imageSrc(originalKey, shot.thumbSrc)}
                                alt={shot.title}
                                loading="lazy"
                                decoding="async"
                                onError={() => markImageFailed(originalKey)}
                              />
                            )}
                            {selecting ? <span className="shot-select-marker" aria-hidden="true">{selection.has(shot.id) ? '✓' : '○'}</span> : (
                              <span className="card-open"><ImagesIcon size={20} /></span>
                            )}
                          </div>
                          <div className="shot-caption">
                            <strong>{shot.title}</strong>
                            <span>
                              {unavailable ? (shot.backedUp ? '已备份' : '原图不可用') : gameId ? shot.date : shot.gameName}
                            </span>
                          </div>
                        </button>
                        {originalFailed ? (
                          <div className="card-actions">
                            <button
                              className="card-retry"
                              onClick={() => retryImage(originalKey)}
                            >
                              <ArrowClockwiseIcon size={14} />
                              重新加载原图
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
                {loadMoreError ? (
                  <div className="error-banner inline" role="alert">
                    <WarningCircleIcon size={20} />
                    <div>
                      <strong>加载更多失败</strong>
                      <p>{loadMoreError}</p>
                      <p className="muted small">已加载的 {viewerItems.length} 张仍然有效。</p>
                    </div>
                    <button disabled={loadingMore} onClick={() => void loadMore()}>
                      <ArrowClockwiseIcon size={16} />
                      重试
                    </button>
                  </div>
                ) : null}
                {nextCursor ? (
                  <div className="load-more-sentinel" ref={loadMoreSentinelRef}>
                    <span className="muted small">
                      {loadingMore
                        ? '正在加载更多…'
                        : `已加载 ${viewerItems.length} 张，继续向下滚动会自动加载`}
                    </span>
                  </div>
                ) : (
                  <div className="load-more-sentinel">
                    <span className="muted small">已全部加载 {viewerItems.length} 张</span>
                  </div>
                )}
              </>
            ) : (
              selectedGame && !loading && !loadError && !search.trim() && !dateFrom && !dateTo && selectedGame.assetCount === 0
                ? <div className="empty-state">
                    <ImagesIcon size={42} weight="light" />
                    <h2>这个游戏还没有截图</h2>
                    <p>在 Steam 截图后，可以扫描对应的数据来源。</p>
                  </div>
                : emptyBlock
            )}
          </>
        )}

        {inGameLibrary && games.length > 0 && <SetupChecklist steps={setupSteps} />}
        {page === 'clips' && <SteamClips key={recordingKind} initialKind={recordingKind} />}
        {page === 'sync' && <SyncCenter />}
        {page === 'settings' && (
          <div className="settings-page settings-stack">
            <SettingsGroup title="外观">
              <SettingsCard icon={<PaletteIcon />} title="主题" description="跟随系统时按 Windows 的亮暗偏好自动切换">
                <div className="set-segmented theme-options" role="group" aria-label="主题">
                  {(
                    [
                      { value: 'light', title: '日间', icon: SunIcon },
                      { value: 'dark', title: '夜间', icon: MoonIcon },
                      { value: 'system', title: '跟随系统', icon: DesktopIcon }
                    ] as const
                  ).map((item) => (
                    <button
                      className={theme === item.value ? 'active' : ''}
                      key={item.value}
                      onClick={() => setTheme(item.value)}
                      aria-pressed={theme === item.value}
                    >
                      <item.icon size={16} />
                      <span>{item.title}</span>
                    </button>
                  ))}
                </div>
              </SettingsCard>
            </SettingsGroup>

            <SettingsGroup title="截图来源">
              <SettingsCard
                icon={<HardDrivesIcon />}
                title="数据来源"
                description={
                  sources.length > 0
                    ? `已登记 ${sources.length} 个 Steam 目录 · 索引 ${stats?.assets ?? 0} 张截图${stats && stats.missingFiles > 0 ? ` · ${stats.missingFiles} 个来源文件当前缺失` : ''}`
                    : '还没有登记 Steam 目录。扫描只读取来源，不复制、不修改任何文件'
                }
              >
                <button onClick={() => void openSources()}>管理来源</button>
              </SettingsCard>
              <SettingsExpander
                icon={<KeyIcon />}
                title="游戏名称补全"
                description="未安装的游戏只有 AppID。填一个 Steam Web API Key，就能从商店把名字补全并存在本机"
                control={<span className="set-pill" data-tone={steamKey?.configured ? 'ok' : undefined}>{steamKey?.configured ? '已配置' : '未配置'}</span>}
              >
                {steamKey && !steamKey.storageAvailable ? (
                  <SettingsRow>
                    <p className="set-note">当前系统无法安全加密保存密钥，因此不提供配置；不会以明文保存。</p>
                  </SettingsRow>
                ) : (
                  <SettingsRow title="Steam Web API Key" description={steamKey?.configured ? '已保存；填入新值可替换' : '可留空跳过'}>
                    <input
                      className="set-input-grow"
                      type="password"
                      placeholder={steamKey?.configured ? '已保存，填入新值可替换' : '粘贴密钥'}
                      value={steamKeyInput}
                      onChange={(event) => setSteamKeyInput(event.target.value)}
                      aria-label="Steam Web API Key"
                    />
                    <button disabled={steamBusy || steamKeyInput.trim().length === 0} onClick={() => void saveSteamKey()}>
                      保存
                    </button>
                    {steamKey?.configured ? (
                      <button disabled={steamBusy} onClick={() => void saveSteamKey('')}>
                        清除
                      </button>
                    ) : null}
                  </SettingsRow>
                )}
                <SettingsRow
                  title="补全游戏信息"
                  description={`本地已缓存 ${steamKey?.cachedNames ?? 0} 条名称。${steamKey?.configured ? '补全后重新扫描或换电脑也不会丢' : '未配置密钥时，未安装游戏显示为「未知游戏（AppID）」'}`}
                >
                  <button disabled={steamBusy || !steamKey?.configured} onClick={() => void runCompleteNames()}>
                    <ArrowsClockwiseIcon size={16} />
                    {steamBusy ? '补全中…' : '立即补全'}
                  </button>
                </SettingsRow>
                {steamNote ? (
                  <SettingsRow>
                    <p className="set-note">{steamNote}</p>
                  </SettingsRow>
                ) : null}
              </SettingsExpander>
            </SettingsGroup>

            <SettingsGroup
              title="备份地址"
              actions={<span className="set-pill" data-tone={targets.length > 0 ? 'ok' : undefined}>{targets.length > 0 ? `${targets.length} 个` : '未配置'}</span>}
            >
              {targets.map((target) => (
                <SettingsCard
                  key={target.remoteId}
                  icon={target.kind === 'folder' ? <FolderOpenIcon /> : <CloudIcon />}
                  title={<code title={target.baseUrl}>{target.baseUrl}</code>}
                  description={`${target.kind === 'folder' ? '文件夹' : 'WebDAV'} · 已备份 ${target.verified}${target.pending > 0 ? ` · 待 ${target.pending}` : ''}${target.failed > 0 ? ` · 失败 ${target.failed}` : ''}`}
                >
                  <button aria-label="移除这个备份地址" onClick={() => void removeTarget(target.remoteId)}>
                    <XIcon size={16} />
                    移除
                  </button>
                </SettingsCard>
              ))}
              <SettingsExpander
                icon={<PlusIcon />}
                title="添加备份地址"
                description="可以配多个：本机盘、NAS 共享、WebDAV 都行，备份会一次写到全部地址"
                defaultOpen={targets.length === 0}
              >
                <SettingsRow title="类型">
                  <div className="set-segmented" role="group" aria-label="备份地址类型">
                    <button
                      type="button"
                      aria-pressed={connectForm.kind === 'webdav'}
                      onClick={() => setConnectForm({ ...connectForm, kind: 'webdav' })}
                    >
                      WebDAV 服务
                    </button>
                    <button
                      type="button"
                      aria-pressed={connectForm.kind === 'folder'}
                      onClick={() => setConnectForm({ ...connectForm, kind: 'folder' })}
                    >
                      本机 / NAS 文件夹
                    </button>
                  </div>
                </SettingsRow>
                {connectForm.kind === 'webdav' && !remoteState?.credentialStorageAvailable ? (
                  <SettingsRow>
                    <p className="set-note">当前系统无法安全加密保存密码，因此不提供 WebDAV 连接；不会以明文保存凭据。文件夹远端不需要密码，可以直接用。</p>
                  </SettingsRow>
                ) : (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault()
                      void connectRemoteAction()
                    }}
                  >
                    {connectForm.kind === 'folder' ? (
                      <SettingsRow title="目录" description={connectForm.folderPath || '尚未选择远端目录'}>
                        <button type="button" onClick={() => void pickRemoteFolder()}>
                          选择目录
                        </button>
                      </SettingsRow>
                    ) : (
                      <>
                        <SettingsRow title="地址" description="填到 WebDAV 的实际入口；只填主机名时会自动试 /webdav、/dav 这类常见前缀">
                          <input
                            className="set-input-grow"
                            type="url"
                            placeholder="https://dav.example.com/screenshots/"
                            required
                            autoComplete="off"
                            aria-label="WebDAV 地址"
                            value={connectForm.baseUrl}
                            onChange={(event) => setConnectForm({ ...connectForm, baseUrl: event.target.value })}
                          />
                          <button type="button" disabled={connectForm.baseUrl.trim().length === 0} onClick={() => setBrowserOpen(true)}>
                            浏览…
                          </button>
                        </SettingsRow>
                        <SettingsRow title="用户名">
                          <input
                            autoComplete="off"
                            aria-label="用户名"
                            value={connectForm.username}
                            onChange={(event) => setConnectForm({ ...connectForm, username: event.target.value })}
                          />
                        </SettingsRow>
                        <SettingsRow title="密码" description="应用专用密码也可以">
                          <input
                            type="password"
                            autoComplete="new-password"
                            aria-label="密码 / 应用专用密码"
                            value={connectForm.password}
                            onChange={(event) => setConnectForm({ ...connectForm, password: event.target.value })}
                          />
                        </SettingsRow>
                      </>
                    )}
                    <SettingsFooter>
                      <span className="set-footer-note">
                        {connectForm.kind === 'folder'
                          ? '备份直接写进这个目录，里面会自己建 steam-gallery-v1/<备份 ID>/，不改已有文件'
                          : '密码只保存在本机系统加密存储，不写入数据库，也不进日志'}
                      </span>
                      <button type="submit" className="primary" disabled={connecting}>
                        {connecting ? '连接中…' : '测试并连接'}
                      </button>
                    </SettingsFooter>
                  </form>
                )}
                {capabilities ? (
                  <ul className="capability-list">
                    {capabilities.map((item) => (
                      <li key={item.name} className={item.ok ? 'ok' : 'fail'}>
                        {item.ok ? <CheckIcon size={15} /> : <WarningCircleIcon size={15} />}
                        <strong>{item.name}</strong>
                        <span>{item.detail}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </SettingsExpander>
              {remoteConnected ? (
                <SettingsCard
                  icon={<TrashIcon />}
                  title="断开当前连接"
                  description={`${remoteState?.kind === 'folder' ? '目录' : 'WebDAV'} ${remoteState?.baseUrl ?? ''}${remoteState?.kind === 'folder' ? '' : ' · 同时删除本机保存的凭据'}`}
                >
                  <button onClick={() => void disconnectRemoteAction()}>断开</button>
                </SettingsCard>
              ) : null}
            </SettingsGroup>

            <SettingsGroup title="日常使用">
              <SettingsCard icon={<ImageSquareIcon />} title="图片优先原图" description="直接显示高清原图，不用来源自带的约 200px 缩略图；关闭后先给缩略图，省内存">
                <Switch
                  label="图片优先原图"
                  checked={settings?.preferOriginalImages !== false}
                  onChange={(checked) => void patchSettings({ preferOriginalImages: checked })}
                />
              </SettingsCard>
              <SettingsExpander
                icon={<TimerIcon />}
                title="后台自动收集"
                description="按间隔增量扫描 Steam 来源，新截图会自动纳入备份范围"
                control={
                  <Switch label="后台自动收集" checked={settings?.autoCollect === true} onChange={(checked) => void patchSettings({ autoCollect: checked })} />
                }
                open={settings?.autoCollect === true}
              >
                <SettingsRow title="收集间隔" description="5–1440 分钟">
                  <input
                    className="number-input set-input-short"
                    type="number"
                    min={5}
                    max={1440}
                    aria-label="收集间隔（分钟）"
                    value={settings?.autoCollectIntervalMinutes ?? 60}
                    onChange={(event) =>
                      void patchSettings({
                        autoCollectIntervalMinutes: Math.max(5, Number(event.target.value) || 60)
                      })
                    }
                  />
                  <span>分钟</span>
                </SettingsRow>
                <SettingsRow title="收集后自动备份到远端" description={remoteConnected || targets.length > 0 ? '每轮收集完顺带上传' : '需要先添加备份地址；没有地址时会跳过并记录'}>
                  <Switch
                    label="收集后自动备份到远端"
                    checked={settings?.autoBackup === true}
                    onChange={(checked) => void patchSettings({ autoBackup: checked })}
                  />
                </SettingsRow>
              </SettingsExpander>
              <SettingsCard icon={<TrayIcon />} title="关闭窗口时留在托盘" description="任务继续执行；从托盘菜单退出才真正结束">
                <Switch label="关闭窗口时留在托盘" checked={settings?.closeToTray === true} onChange={(checked) => void patchSettings({ closeToTray: checked })} />
              </SettingsCard>
              <SettingsCard icon={<PowerIcon />} title="开机自动启动" description="登录 Windows 后直接开始后台收集">
                <Switch label="开机自动启动" checked={settings?.launchAtLogin === true} onChange={(checked) => void patchSettings({ launchAtLogin: checked })} />
              </SettingsCard>
              <p className="set-meta">
                预览缓存：{previewState ? `${previewState.count} 张 / ${formatBytes(previewState.bytes)}` : '读取中…'}
                {previewState && previewState.pending > 0 ? ` · 后台待生成 ${previewState.pending} 张` : ''}（浏览时自动补齐，可随时删除重建）
              </p>
            </SettingsGroup>

            <SettingsGroup title="版本与更新">
              <SettingsCard icon={<ArrowClockwiseIcon />} title="自动检查更新" description="启动一分钟后查一次，之后每 6 小时一次；查到就在后台下好，退出时装上">
                <Switch
                  label="自动检查更新"
                  checked={settings?.autoCheckUpdates !== false}
                  onChange={(checked) => void patchSettings({ autoCheckUpdates: checked })}
                />
              </SettingsCard>
              <SettingsExpander
                icon={<InfoIcon />}
                title={`拾光 · Steam 截图管理器 ${appVersion}`}
                description={
                  updateState?.phase === 'downloading' && updateState.progress
                    ? `正在下载 ${updateState.availableVersion}：${updateState.progress.percent}%${
                        updateState.progress.total > 0
                          ? `（${formatBytes(updateState.progress.transferred)} / ${formatBytes(updateState.progress.total)}）`
                          : ''
                      }`
                    : updateState?.phase === 'disabled'
                      ? '当前是开发运行或工具模式，不连接更新源；安装版会自动检查'
                      : updateState?.availableVersion && updateState.phase !== 'up-to-date'
                        ? `可更新到 ${updateState.availableVersion}`
                        : '更新来自 GitHub Releases；下载完可以选择重启安装，或下次退出时自动装上'
                }
                control={
                  <>
                    {updateState?.phase === 'downloaded' ? (
                      <button className="primary" onClick={() => void installUpdate()}>
                        重启并安装
                      </button>
                    ) : null}
                    {updateState?.phase === 'available' ? (
                      <button className="primary" disabled={updateBusy} onClick={() => void runUpdateAction('downloadUpdate')}>
                        下载更新
                      </button>
                    ) : null}
                    <button disabled={updateBusy || updateState?.phase === 'disabled'} onClick={() => void runUpdateAction('checkForUpdates')}>
                      {updateState?.phase === 'checking' ? '检查中…' : '检查更新'}
                    </button>
                  </>
                }
                open={(updateState?.releaseNotes && updateState.phase !== 'up-to-date') || diagnostics ? true : undefined}
              >
                {updateState?.errorMessage ? (
                  <SettingsRow>
                    <p className="set-note set-error">上次检查：{updateState.errorMessage}</p>
                  </SettingsRow>
                ) : null}
                {updateState?.releaseNotes && updateState.phase !== 'up-to-date' ? (
                  <SettingsRow wide title="本版更新内容">
                    <div className="update-notes__body">
                      {parseReleaseNotes(updateState.releaseNotes).map((group, groupIndex) => (
                        <div className="update-notes__group" key={groupIndex}>
                          {group.title ? <strong>{group.title}</strong> : null}
                          <ul>
                            {group.items.map((item, itemIndex) => (
                              <li key={itemIndex}>
                                <InlineTokens tokens={parseInlineMarkdown(item)} />
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </SettingsRow>
                ) : null}
                <SettingsRow title="工程诊断" description="数据库自检、目录选择等调用真实的桌面接口">
                  <button onClick={() => setDiagnostics(!diagnostics)} aria-expanded={diagnostics}>
                    <WrenchIcon size={16} />
                    {diagnostics ? '收起' : '展开'}
                  </button>
                </SettingsRow>
                {diagnostics ? (
                  <div className="settings-card diagnostics">
                    {!hasApi ? <p>工程诊断需要在 Electron 桌面应用中打开。</p> : <Diagnostics />}
                  </div>
                ) : null}
              </SettingsExpander>
            </SettingsGroup>
          </div>
        )}
        <footer className="page-footer">
          <span>留住游戏里的好时光</span>
          <span>
            {stats ? `索引 ${stats.assets} 张 · ${formatBytes(stats.bytes)} · 来源只读` : '尚未建立索引'}
          </span>
        </footer>
      </main>

      {sourcesOpen && (
        <Modal label="数据来源" onClose={() => setSourcesOpen(false)} className="collect-dialog">
          <div className="modal-content">
            <div className="section-heading">
              <h2>数据来源</h2>
              <button
                className="icon-button"
                aria-label="关闭数据来源"
                onClick={() => setSourcesOpen(false)}
              >
                <XIcon size={22} />
              </button>
            </div>
            <p className="muted">
              扫描只读。Steam 目录按游戏归类，普通截图文件夹各自成为一个相册。
            </p>

            <div className="section-heading">
              <h3>已登记来源</h3>
              <div className="actions">
                <button onClick={() => void addSource()}>添加 Steam 目录</button>
                <button onClick={() => void addSource(undefined, 'image-folder')}>添加截图文件夹</button>
              </div>
            </div>
            {sources.length === 0 ? (
              <p className="panel-note">可以添加 Steam 数据目录或普通截图文件夹。</p>
            ) : (
              <div className="collect-list">
                {sources.map((source) => (
                  <label key={source.sourceId}>
                    <input
                      type="radio"
                      name="scan-source"
                      checked={scanSourceId === source.sourceId}
                      onChange={() => {
                        setScanSourceId(source.sourceId)
                        setScanAccounts([])
                      }}
                    />
                    <span>
                      {source.rootPath}
                      <small>
                        {source.kind === 'image-folder' ? '截图文件夹' : `${source.accountKeys.length} 个账号`} ·{' '}
                        {source.lastScanStatus ? `上次扫描：${source.lastScanStatus}` : '尚未扫描'}
                        {source.lastScanAt
                          ? ` · ${source.lastScanAt.slice(0, 16).replace('T', ' ')}`
                          : ''}
                      </small>
                    </span>
                    <button
                      className="icon-button"
                      aria-label="移除来源"
                      onClick={(event) => {
                        event.preventDefault()
                        void removeSource(source.sourceId)
                      }}
                    >
                      <TrashIcon size={17} />
                    </button>
                  </label>
                ))}
              </div>
            )}

            {discovered.length > 0 && (
              <>
                <div className="section-heading">
                  <h3>自动发现</h3>
                  <button
                    disabled={discovered.every((root) => root.registeredSourceId)}
                    onClick={() => void addSource(discovered.map((root) => root.rootPath))}
                  >
                    全部登记
                  </button>
                </div>
                <p className="panel-note">
                  {discovered
                    .map(
                      (root) =>
                        `${root.rootPath}（${root.kind}${root.registeredSourceId ? ' · 已登记' : ''}，${root.accounts.length} 个账号）`
                    )
                    .join('；')}
                </p>
              </>
            )}

            {selectedScanSource && selectedScanSource.accountKeys.length > 0 && (
              <>
                <div className="section-heading">
                  <h3>扫描账号</h3>
                  <span className="muted">不选表示全部账号</span>
                </div>
                <div className="collect-list">
                  {selectedScanSource.accountKeys.map((accountKey) => {
                    const raw = accountKey.replace(/^steam-/, '')
                    return (
                      <label key={accountKey}>
                        <input
                          type="checkbox"
                          checked={scanAccounts.includes(raw)}
                          onChange={() =>
                            setScanAccounts((current) =>
                              current.includes(raw)
                                ? current.filter((item) => item !== raw)
                                : [...current, raw]
                            )
                          }
                        />
                        <span>{accountKey}</span>
                      </label>
                    )
                  })}
                </div>
              </>
            )}

            <div className="modal-footer">
              <span className="muted">
                {scanRunning ? scanProgressLabel : `已登记 ${sources.length} 个来源`}
              </span>
              {scanRunning ? (
                <button onClick={() => void cancelScan()}>取消扫描</button>
              ) : (
                <button className="primary" disabled={!scanSourceId} onClick={() => void startScan()}>
                  开始扫描
                  <ArrowRightIcon size={17} />
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {browserOpen && connectForm.kind === 'webdav' && (
        <RemoteBrowser
          kind="webdav"
          address={connectForm.baseUrl.trim()}
          username={connectForm.username}
          password={connectForm.password}
          onClose={() => setBrowserOpen(false)}
          onPick={(picked) => {
            setConnectForm((current) => ({ ...current, baseUrl: picked.address }))
            setBrowserOpen(false)
            setToast(`已选择远端目录：${picked.address}`)
          }}
        />
      )}

      {basketOpen && <PhotoBasket basket={basket} onChange={updateBasket} onClose={() => setBasketOpen(false)}
        exporting={exportingSelection} onExport={() => void exportSelection(true)} result={basketResult} previewVersions={imageAttempts} />}

      {comparedShots && <GalleryCompare shots={comparedShots} onClose={() => setComparedShots(null)} />}

      {viewer !== null && viewerItems.some((item) => item.id === viewer) && (
        <Viewer
          key={viewer}
          items={viewerItems}
          previewVersions={imageAttempts}
          initialId={viewer}
          canLoadMore={nextCursor !== null}
          loadingMore={loadingMore}
          loadMoreError={loadMoreError}
          onLoadMore={loadMore}
          basket={basket}
          onToggleBasket={(photo) => updateBasket(basket.has(photo.id) ? removePhoto(basket, photo.id) : addPhotos(basket, [photo]))}
          onLocalCopy={refreshViewerAsset}
          onClose={() => setViewer(null)}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast('')}>
            <XIcon size={17} />
          </button>
        </div>
      )}
    </div>
  )
}
