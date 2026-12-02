import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { ArrowClockwiseIcon, DownloadSimpleIcon, FilmStripIcon, FolderOpenIcon, PlayIcon, XIcon } from '@phosphor-icons/react'
import { formatMediaTime, mediaRange, parseMediaTime, type SteamClipCatalog, type SteamClipPlayback, type SteamClipSummary, type SteamFragmentStream, type SteamMediaKind } from '@shared/steam-clip'
import { call } from './api'
import { Modal } from './Modal'
import { streamStart, streamSteamVideo, type SteamPlaybackProblem } from './steam-fragment-player'
import { formatCapturedAt } from './view-model'
import './steam-recording.css'

function formatDuration(seconds: number | null): string {
  if (seconds === null) return '时长未知'
  return formatMediaTime(seconds)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^(CLIP_[A-Z_]+|JOB_RUNNING)：/, '') : String(error)
}

const STATES = {
  incomplete: '录像文件不完整',
  unsupported: '此格式暂不支持播放',
  recording: '正在录制，结束后可刷新'
} as const

function ClipCover({ clip }: { clip: SteamClipSummary }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="clip-cover">
      {clip.coverUrl && !failed
        ? <img src={clip.coverUrl} alt="" loading="lazy" onError={() => setFailed(true)} />
        : <FilmStripIcon size={32} aria-hidden />}
      {clip.durationSeconds !== null && <span>{formatDuration(clip.durationSeconds)}</span>}
    </div>
  )
}

function FragmentPlayer({ clip, revision, stream, initialTime, onFallback }: {
  clip: SteamClipSummary
  revision: string
  stream: SteamFragmentStream
  initialTime: number
  onFallback: (position: number) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const playback = useRef<ReturnType<typeof streamSteamVideo> | null>(null)
  const [problem, setProblem] = useState<SteamPlaybackProblem | null>(null)
  const [position, setPosition] = useState(initialTime)
  const fallback = useEffectEvent(onFallback)
  const start = streamStart(stream)

  useEffect(() => {
    const element = video.current
    if (!element) return
    const controls = streamSteamVideo(element, clip.id, revision, stream,
      () => fallback(Math.max(0, element.currentTime - start)), setProblem, initialTime)
    playback.current = controls
    return () => {
      playback.current = null
      controls.dispose()
    }
  }, [clip.id, revision, stream, start, initialTime])

  return (
    <>
      <video ref={video} className="clip-fragment-video" controls playsInline poster={clip.coverUrl ?? undefined}
        aria-label="Steam 视频播放器" onTimeUpdate={event =>
          setPosition(Math.max(0, Math.min(stream.duration, event.currentTarget.currentTime - start)))
        } />
      <label className="clip-progress">
        <span>{formatMediaTime(position)}</span>
        <input type="range" min={0} max={stream.duration} step={0.01} value={position}
          aria-label="播放进度" aria-valuetext={formatMediaTime(position, true)}
          onChange={event => {
            if (video.current && video.current.readyState > 0) {
              const time = Number(event.currentTarget.value)
              setPosition(time)
              playback.current?.seek(time)
            }
          }} />
        <span>{formatMediaTime(stream.duration)}</span>
      </label>
      {problem && <p role="alert">{problem.message}</p>}
      {problem?.retryable && <button onClick={() => playback.current?.retry()}>重试读取</button>}
    </>
  )
}

export function ClipPlayer({ clip, autoStart = false, onClose }: {
  clip: SteamClipSummary
  autoStart?: boolean
  onClose: () => void
}) {
  const background = clip.kind === 'background'
  const duration = clip.durationSeconds ?? 0
  const limit = Math.floor(duration * 1000 + 0.000001) / 1000
  const [start, setStart] = useState('0:00')
  const [end, setEnd] = useState(() => formatMediaTime(Math.min(30, limit), true))
  const [prepared, setPrepared] = useState<SteamClipPlayback | null>(null)
  const [initialTime, setInitialTime] = useState(0)
  const [showExport, setShowExport] = useState(false)
  const opened = useRef(false)
  const [preparing, setPreparing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exported, setExported] = useState<string | null>(null)
  const range = mediaRange(parseMediaTime(start), parseMediaTime(end), duration)

  const changeRange = (edge: 'start' | 'end', value: string) => {
    if (edge === 'start') setStart(value)
    else setEnd(value)
    setExported(null)
    setError(null)
  }

  const prepare = async (compatible = false, position = 0) => {
    if (compatible) setPrepared(null)
    setPreparing(true)
    setError(null)
    try {
      const result = await call(api => api.prepareSteamClip({ id: clip.id, compatible }))
      setInitialTime(position)
      setPrepared(result)
    } catch (error) {
      setError(message(error))
    } finally {
      setPreparing(false)
    }
  }

  const openVideo = useEffectEvent(() => void prepare())
  useEffect(() => {
    if ((background || autoStart) && !opened.current) {
      opened.current = true
      openVideo()
    }
  }, [background, autoStart])

  const save = async () => {
    if (!prepared || (background && !range)) return
    setExporting(true)
    setError(null)
    setExported(null)
    try {
      const result = await call(api => api.exportSteamClip({ id: clip.id, revision: prepared.revision, range: background ? range ?? undefined : undefined }))
      if (result) setExported(result.fileName)
    } catch (error) {
      setError(message(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <Modal label={`${clip.gameName} 的${background ? '后台录像' : '剪辑'}`} className="clip-player" onClose={() => {
      if (!preparing && !exporting) onClose()
    }}>
      <div className="clip-player-body">
        <header className="clip-player-header">
          <div>
            <h2>{clip.gameName}</h2>
            <p>{formatCapturedAt(clip.capturedAt)} · {formatDuration(clip.durationSeconds)}</p>
          </div>
          <button aria-label="关闭播放器" onClick={onClose} disabled={preparing || exporting}><XIcon size={18} /></button>
        </header>
        {prepared?.stream
          ? <FragmentPlayer key={prepared.revision} clip={clip} revision={prepared.revision} stream={prepared.stream}
              initialTime={initialTime} onFallback={position => {
                if (prepared.stream.compatible) {
                  setPrepared(null)
                  setError('无法读取或转换这段录像。请确认录像分片仍可访问。')
                } else void prepare(true, position)
              }} />
          : prepared
          ? <video controls autoPlay playsInline src={prepared.videoUrl} poster={clip.coverUrl ?? undefined}
              onError={() => setError('播放器无法打开这份视频。')} aria-label="Steam 视频播放器" />
          : <ClipCover clip={clip} />}
        {background && showExport && (
          <div className="clip-range">
            <div className="clip-filters">
              <label>导出起点 <input value={start} onChange={event => changeRange('start', event.target.value)}
                disabled={preparing || exporting} inputMode="text" spellCheck={false} /></label>
              <label>导出终点 <input value={end} onChange={event => changeRange('end', event.target.value)}
                disabled={preparing || exporting} inputMode="text" spellCheck={false} /></label>
            </div>
            <p className="panel-note">
              {range
                ? `保留范围 0:00–${formatMediaTime(limit, true)} · 已选 ${formatMediaTime(range.endSeconds - range.startSeconds, true)}`
                : `请输入 0:00–${formatMediaTime(limit, true)} 内的起止时间，至少相差 0.1 秒。`}
              {clip.sourceStartSeconds ? ` · 保留部分从原录像 ${formatMediaTime(clip.sourceStartSeconds, true)} 开始` : ''}
            </p>
          </div>
        )}
        {preparing && <p role="status">正在准备预览…</p>}
        {error && <p role="alert">{error}</p>}
        {exported && <p role="status">已导出 {exported}</p>}
        <div className="clip-actions">
          {!prepared && !preparing && <button className="primary" onClick={() => void prepare()}>
            <PlayIcon size={18} /> 播放
          </button>}
          {preparing && <button onClick={() => void call(api => api.cancelSteamClip()).catch(error => setError(message(error)))}>取消准备</button>}
          {prepared && background && !showExport && <button className="primary" onClick={() => setShowExport(true)}>
            <DownloadSimpleIcon size={18} /> 选段导出
          </button>}
          {prepared && background && showExport && <button onClick={() => setShowExport(false)} disabled={exporting}>收起选段</button>}
          {prepared && (!background || showExport) && <button className="primary" onClick={() => void save()}
            disabled={exporting || (background && !range)}>
            <DownloadSimpleIcon size={18} /> {exporting ? '正在导出…' : '导出 MP4'}
          </button>}
        </div>
      </div>
    </Modal>
  )
}

export function SteamClips({ initialKind = 'clip' }: { initialKind?: SteamMediaKind } = {}) {
  const [catalog, setCatalog] = useState<SteamClipCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [game, setGame] = useState('')
  const [account, setAccount] = useState('')
  const [kind, setKind] = useState<SteamMediaKind>(initialKind)
  const [selected, setSelected] = useState<SteamClipSummary | null>(null)

  useEffect(() => {
    let current = true
    void call(api => api.listSteamClips())
      .then(result => { if (current) setCatalog(result) })
      .catch(error => { if (current) setError(message(error)) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [])

  const refresh = async (mode: 'scan' | 'pick' | 'clear') => {
    setLoading(true)
    setError(null)
    try {
      const result = await call(api => {
        if (mode === 'pick') return api.pickSteamClipsFolder()
        if (mode === 'clear') return api.clearSteamClipsFolder()
        return api.listSteamClips()
      })
      if (!result) return
      setCatalog(result)
      const items = result.clips.filter(clip => clip.kind === kind)
      if (!items.some(clip => clip.gameId === game)) setGame('')
      if (!items.some(clip => (clip.accountId ?? 'custom') === account)) setAccount('')
    } catch (error) {
      setError(message(error))
    } finally {
      setLoading(false)
    }
  }

  const { games, accounts, visible } = useMemo(() => {
    const clips = catalog?.clips.filter(item => item.kind === kind) ?? []
    return {
      games: new Map(clips.map(clip => [clip.gameId, clip.gameName])),
      accounts: new Map(clips.map(clip => [clip.accountId ?? 'custom', clip.accountName])),
      visible: clips.filter(clip => (!game || clip.gameId === game) && (!account || (clip.accountId ?? 'custom') === account))
    }
  }, [catalog, game, account, kind])

  const changeKind = (value: SteamMediaKind) => {
    setKind(value)
    setGame('')
    setAccount('')
  }
  const itemType = kind === 'clip' ? '剪辑' : '后台录像'
  const counts = catalog?.clips.reduce((total, clip) => {
    total[clip.kind] += 1
    return total
  }, { clip: 0, background: 0 })

  return (
    <section aria-label="Steam 录像">
      <div className="clip-tabs" role="group" aria-label="录像类型">
        <button aria-pressed={kind === 'clip'} onClick={() => changeKind('clip')}>已保存剪辑{counts ? ` · ${counts.clip}` : ''}</button>
        <button aria-pressed={kind === 'background'} onClick={() => changeKind('background')}>后台录像{counts ? ` · ${counts.background}` : ''}</button>
      </div>
      <div className="clip-toolbar">
        <div className="clip-filters">
          <label>游戏 <select value={game} onChange={event => setGame(event.target.value)} disabled={!games.size}>
            <option value="">全部游戏</option>
            {[...games].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>账号 <select value={account} onChange={event => setAccount(event.target.value)} disabled={!accounts.size}>
            <option value="">全部账号</option>
            {[...accounts].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
        </div>
        <div className="clip-actions">
          <button onClick={() => void refresh('scan')} disabled={loading}><ArrowClockwiseIcon size={18} /> 刷新</button>
          <button onClick={() => void refresh('pick')} disabled={loading}><FolderOpenIcon size={18} /> 选择录像目录</button>
          {catalog?.hasCustomFolder && <button onClick={() => void refresh('clear')} disabled={loading}>移除自选目录</button>}
        </div>
      </div>
      {loading && <p className="panel-note" role="status">正在读取 Steam 录像…</p>}
      {error && <p className="panel-note" role="alert">{error}</p>}
      {!!catalog?.unreadableFolders && <p className="panel-note" role="status">有 {catalog.unreadableFolders} 个 Steam 来源或录制目录暂时无法访问。</p>}
      {!loading && !error && visible.length === 0 && (
        <div className="empty-state">
          <FilmStripIcon size={35} />
          <h2>{counts?.[kind] ? `没有符合筛选的${itemType}` : `没有找到${itemType}`}</h2>
          {!counts?.[kind] && <p>如果修改过录制位置，请选择「Steam → 设置 → 游戏录像」里的录制目录。</p>}
        </div>
      )}
      {visible.length > 0 && (
        <ul className="clip-grid">
          {visible.map(clip => (
            <li key={clip.id} className="clip-card">
              <ClipCover key={clip.coverUrl ?? clip.id} clip={clip} />
              <div className="clip-card-body">
                <strong>{clip.gameName}</strong>
                <span>{formatCapturedAt(clip.capturedAt)} · {clip.accountName}</span>
                {clip.state === 'ready'
                  ? <button onClick={() => setSelected(clip)}><PlayIcon size={17} /> {kind === 'clip' ? '打开剪辑' : '打开录像'}</button>
                  : <span>{STATES[clip.state]}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {selected && <ClipPlayer key={selected.id} clip={selected} onClose={() => setSelected(null)} />}
    </section>
  )
}
