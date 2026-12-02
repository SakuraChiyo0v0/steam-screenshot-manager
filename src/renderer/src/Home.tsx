import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowClockwiseIcon, CaretRightIcon, FilmStripIcon, GameControllerIcon, ImagesIcon, PlayIcon } from '@phosphor-icons/react'
import type { ManagedGameDto } from '@shared/managed-games'
import { formatMediaTime, type SteamClipSummary, type SteamMediaKind } from '@shared/steam-clip'
import { IMAGE_FAILURE_KEYS, withRetryToken } from '@shared/gallery-view'
import { describeError } from '@shared/messages'
import { call, getApi } from './api'
import { ClipPlayer } from './SteamClips'
import { Viewer } from './Viewer'
import { dateOrder, formatCapturedAt, formatGameActivity, formatLastPlayedAt, toViewerItem } from './view-model'
import './home.css'

const PREVIEW_LIMIT = 3
const READ_GAMES = () => call(api => api.listManagedGames()).then(catalog => catalog.games)
const READ_SCREENSHOTS = () => call(api => api.listAssets({ sort: 'captured-desc', limit: PREVIEW_LIMIT })).then(page => page.items)
const READ_VIDEOS = () => call(api => api.listSteamClips())
const MEDIA_FILTERS = [
  { kind: 'all', title: '全部' },
  { kind: 'screenshot', title: '截图' },
  { kind: 'clip', title: '剪辑' },
  { kind: 'background', title: '录像' }
] as const

type MediaFilter = (typeof MEDIA_FILTERS)[number]['kind']
type RecentMedia =
  | { kind: 'screenshot'; id: string; name: string; date: string | null; cover: string | null }
  | { kind: SteamMediaKind; id: string; name: string; date: string; cover: string | null; clip: SteamClipSummary }

function useHomeSource<T>(read: () => Promise<T>, revision: string, enabled: boolean) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let current = true
    setLoading(true)
    setError(null)
    void read().then(result => {
      if (current) setData(result)
    }).catch((reason: unknown) => {
      if (current) setError(describeError(reason instanceof Error ? reason.message : String(reason)))
    }).finally(() => {
      if (current) setLoading(false)
    })
    return () => { current = false }
  }, [read, revision, attempt, enabled])

  return { data, loading, error, retry: () => setAttempt(value => value + 1) }
}

function HomeArt({ url, fallback }: { url: string | null; fallback: ReactNode }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  return url && failedUrl !== url
    ? <img src={url} alt="" decoding="async" onError={() => setFailedUrl(url)} />
    : <span className="home-art-placeholder" aria-hidden="true">{fallback}</span>
}

function HomeReadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="home-read-error" role="alert">
    <span>{message}</span>
    <button onClick={onRetry}><ArrowClockwiseIcon size={15} /> 重试</button>
  </div>
}

export function Home({
  revision, previewVersions, launchingAppId, onLaunch, onOpenGame, onOpenLibrary,
  onOpenSources, onOpenScreenshots, onOpenVideos
}: {
  revision: string
  previewVersions: Readonly<Record<string, number>>
  launchingAppId: string | null
  onLaunch: (game: ManagedGameDto) => void
  onOpenGame: (game: ManagedGameDto) => void
  onOpenLibrary: () => void
  onOpenSources: () => void
  onOpenScreenshots: () => void
  onOpenVideos: (kind: SteamMediaKind) => void
}) {
  const hasApi = getApi() !== null
  const activity = useHomeSource(READ_GAMES, revision, hasApi)
  const screenshots = useHomeSource(READ_SCREENSHOTS, revision, hasApi)
  const videos = useHomeSource(READ_VIDEOS, revision, hasApi)
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all')
  const [selectedShot, setSelectedShot] = useState<string | null>(null)
  const [selectedVideo, setSelectedVideo] = useState<SteamClipSummary | null>(null)

  const recentGames = useMemo(() => (activity.data ?? [])
    .filter(game => dateOrder(game.lastPlayedAt) > 0)
    .sort((a, b) => dateOrder(b.lastPlayedAt) - dateOrder(a.lastPlayedAt))
    .slice(0, 4), [activity.data])
  const [featuredGame, ...otherGames] = recentGames
  const showScreenshots = mediaFilter === 'all' || mediaFilter === 'screenshot'
  const showVideos = mediaFilter !== 'screenshot'
  const media = useMemo(() => {
    const items: RecentMedia[] = []
    if (showScreenshots) {
      for (const asset of screenshots.data ?? []) {
        const version = previewVersions[IMAGE_FAILURE_KEYS.original(asset.assetId)] ?? 0
        items.push({ kind: 'screenshot', id: asset.assetId, name: asset.gameName,
          date: asset.capturedAt, cover: asset.available ? withRetryToken(asset.thumbnailUrl, version) : null })
      }
    }
    if (showVideos) {
      const names = new Map<string, string>()
      for (const game of activity.data ?? []) {
        if (game.appId && game.name !== game.gameKey && game.name !== `未知游戏（${game.appId}）`) {
          names.set(game.appId, game.name)
        }
      }
      for (const clip of videos.data?.clips ?? []) {
        if (clip.state !== 'ready' || (mediaFilter !== 'all' && clip.kind !== mediaFilter)) continue
        const knownName = clip.gameName === `游戏 ${clip.gameId}` ? names.get(clip.gameId) : undefined
        const video = knownName ? { ...clip, gameName: knownName } : clip
        items.push({ kind: video.kind, id: video.id, name: video.gameName, date: video.capturedAt, cover: video.coverUrl, clip: video })
      }
    }
    return items.sort((a, b) => dateOrder(b.date) - dateOrder(a.date)).slice(0, PREVIEW_LIMIT)
  }, [activity.data, mediaFilter, previewVersions, screenshots.data, videos.data, showScreenshots, showVideos])
  const viewerItems = useMemo(() => (screenshots.data ?? []).map(toViewerItem), [screenshots.data])
  const mediaLoading = (showScreenshots && screenshots.loading) || (showVideos && videos.loading)
  const unreadableFolders = showVideos ? videos.data?.unreadableFolders ?? 0 : 0
  const mediaError = (showScreenshots && screenshots.error) || (showVideos && videos.error) || unreadableFolders > 0

  if (!hasApi) return <div className="empty-state">
    <GameControllerIcon size={36} weight="light" />
    <h2>需要桌面环境</h2>
    <p>请在拾光应用里查看本机 Steam 游戏与媒体。</p>
  </div>

  return (
    <div className="home">
      <section className="home-section" aria-labelledby="home-play-heading">
        <h2 id="home-play-heading">继续游玩</h2>
        {activity.error && <HomeReadError message={`无法读取游玩记录。 ${activity.error}`} onRetry={activity.retry} />}
        {featuredGame ? (
          <div className={`home-play-grid${otherGames.length ? '' : ' home-play-solo'}`}>
            <article className="home-featured">
              <HomeArt key={featuredGame.gameKey} url={featuredGame.coverUrl} fallback={<GameControllerIcon size={56} weight="light" />} />
              <div className="home-featured-details">
                <h3 title={featuredGame.name}>{featuredGame.name}</h3>
                <p>{formatGameActivity(featuredGame)}</p>
                <div className="home-featured-actions">
                  {featuredGame.canLaunch && <button className="primary" disabled={launchingAppId !== null}
                    onClick={() => onLaunch(featuredGame)}>
                    <PlayIcon size={16} weight="fill" /> {launchingAppId === featuredGame.appId ? '正在打开 Steam…' : '启动游戏'}
                  </button>}
                  <button onClick={() => onOpenGame(featuredGame)}>游戏详情</button>
                </div>
              </div>
            </article>
            {otherGames.length > 0 && <div className="home-recent">
              <h3>最近游玩</h3>
              <ul>
                {otherGames.map(game => <li key={game.gameKey}>
                  <button className="card-main home-recent-row" title={game.name} onClick={() => onOpenGame(game)}>
                    <span className="home-recent-art"><HomeArt url={game.coverUrl} fallback={<GameControllerIcon size={22} />} /></span>
                    <strong>{game.name}</strong>
                    <span className="home-recent-date">{formatLastPlayedAt(game.lastPlayedAt)}</span>
                  </button>
                </li>)}
              </ul>
            </div>}
          </div>
        ) : activity.loading ? <p className="home-note" role="status">正在读取 Steam 游玩记录…</p>
          : !activity.error && <div className="home-note">
            <span>还没有找到本机 Steam 游玩记录。</span>
            <button onClick={activity.data?.length ? onOpenLibrary : onOpenSources}>
              {activity.data?.length ? '浏览游戏库' : '数据来源'}
            </button>
          </div>}
      </section>

      <section className="home-section" aria-labelledby="home-media-heading">
        <h2 id="home-media-heading">最近媒体</h2>
        <div className="home-media-toolbar">
          <div className="tabs" role="group" aria-label="媒体类型">
            {MEDIA_FILTERS.map(({ kind, title }) => <button key={kind} aria-pressed={mediaFilter === kind}
              className={mediaFilter === kind ? 'active' : ''} onClick={() => setMediaFilter(kind)}>{title}</button>)}
          </div>
          <div className="home-more-media">
            {showScreenshots && <button className="text-button" onClick={onOpenScreenshots}>
              全部截图 <CaretRightIcon size={14} />
            </button>}
            {showVideos && <button className="text-button" onClick={() => onOpenVideos(mediaFilter === 'background' ? 'background' : 'clip')}>
              {mediaFilter === 'clip' ? '全部剪辑' : mediaFilter === 'background' ? '全部录像' : 'Steam 录像'} <CaretRightIcon size={14} />
            </button>}
          </div>
        </div>
        {showScreenshots && screenshots.error && <HomeReadError message={`无法读取最近截图。 ${screenshots.error}`} onRetry={screenshots.retry} />}
        {showVideos && videos.error && <HomeReadError message={`无法读取 Steam 录像。 ${videos.error}`} onRetry={videos.retry} />}
        {unreadableFolders > 0 && !videos.error && <HomeReadError
          message={`有 ${unreadableFolders} 个 Steam 来源或录制目录暂时无法访问。`} onRetry={videos.retry} />}
        {media.length === 0 && (mediaLoading
          ? <p className="home-note" role="status">正在读取最近媒体…</p>
          : !mediaError && <p className="home-note">近期没有{MEDIA_FILTERS.find(item => item.kind === mediaFilter && item.kind !== 'all')?.title ?? '媒体'}可显示。</p>)}
        <div className="game-grid home-media-grid">
          {media.map(item => {
            const type = item.kind === 'screenshot' ? '截图' : item.kind === 'clip' ? '剪辑' : '后台录像'
            return <article className="game-card" key={`${item.kind}:${item.id}`}>
              <button className="card-main" aria-label={`打开${item.name}的${type}`} onClick={() => {
                if (item.kind === 'screenshot') setSelectedShot(item.id)
                else setSelectedVideo(item.clip)
              }}>
                <div className="card-image">
                  <HomeArt url={item.cover} fallback={item.kind === 'screenshot' ? <ImagesIcon size={26} /> : <FilmStripIcon size={26} />} />
                  {item.kind !== 'screenshot' && <span className="image-count">
                    <PlayIcon size={13} weight="fill" /> {item.clip.durationSeconds !== null && formatMediaTime(item.clip.durationSeconds)}
                  </span>}
                </div>
                <div className="home-media-caption">
                  <strong title={item.name}>{item.name}</strong>
                  <span>{type}{item.date && ` · ${formatCapturedAt(item.date)}`}</span>
                </div>
              </button>
            </article>
          })}
        </div>
      </section>
      {selectedShot !== null && viewerItems.some(item => item.id === selectedShot) && <Viewer key={selectedShot}
        items={viewerItems} previewVersions={previewVersions} initialId={selectedShot} canLoadMore={false}
        loadingMore={false} loadMoreError={null} onLoadMore={async () => {}} onLocalCopy={screenshots.retry}
        onClose={() => setSelectedShot(null)} />}
      {selectedVideo && <ClipPlayer key={selectedVideo.id} clip={selectedVideo} autoStart onClose={() => setSelectedVideo(null)} />}
    </div>
  )
}
