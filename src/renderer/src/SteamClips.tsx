import { useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowClockwiseIcon, DownloadSimpleIcon, FilmStripIcon, FolderOpenIcon, PlayIcon, ScissorsIcon, XIcon } from '@phosphor-icons/react'
import { formatMediaTime, mediaRange, parseMediaTime, type SteamClipCatalog, type SteamClipExportState, type SteamClipPlayback, type SteamClipSummary, type SteamMediaKind } from '@shared/steam-clip'
import { call } from './api'
import { Modal } from './Modal'
import { ClipPlayback, type ClipPlaybackControls } from './ClipPlayback'
import { ClipTrimEditor, MIN_TRIM_MILLISECONDS } from './ClipTrimEditor'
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

const EXPORT_STAGES: Record<SteamClipExportState['stage'], string> = {
  choosing: '等待选择保存位置',
  converting: '正在转换视频',
  verifying: '正在校验视频文件',
  saving: '正在保存 MP4'
}

interface ExportRun {
  readonly revision: string
  cancelRequested: boolean
}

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

export function ClipPlayer({ clip, autoStart = false, onClose }: {
  clip: SteamClipSummary
  autoStart?: boolean
  onClose: () => void
}) {
  const background = clip.kind === 'background'
  const duration = clip.durationSeconds ?? 0
  const durationMs = Math.floor(duration * 1000 + 0.000001)
  const [start, setStart] = useState('0:00')
  const [end, setEnd] = useState('0:00')
  const [prepared, setPrepared] = useState<SteamClipPlayback | null>(null)
  const [initialTime, setInitialTime] = useState(0)
  const [editing, setEditing] = useState(false)
  const [ready, setReady] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [playhead, setPlayhead] = useState(0)
  const player = useRef<ClipPlaybackControls>(null)
  const playerBody = useRef<HTMLDivElement>(null)
  const opened = useRef(false)
  const startInitialized = useRef(false)
  const exportRun = useRef<ExportRun | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportState, setExportState] = useState<SteamClipExportState | null>(null)
  const [progressUnavailable, setProgressUnavailable] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exportMessage, setExportMessage] = useState<string | null>(null)
  const range = mediaRange(parseMediaTime(start), parseMediaTime(end), duration)

  const changeRange = (edge: 'start' | 'end', value: string) => {
    player.current?.stopPreview()
    if (edge === 'start') setStart(value)
    else setEnd(value)
    setExportMessage(null)
    setError(null)
  }

  const openEditor = () => {
    const position = player.current?.position() ?? 0
    setPlayhead(position)
    if (!editing && !startInitialized.current) {
      const from = background ? Math.min(Math.round(position * 1000), durationMs - MIN_TRIM_MILLISECONDS) : 0
      setStart(formatMediaTime(from / 1000, true))
      setEnd(formatMediaTime((background ? Math.min(from + 30_000, durationMs) : durationMs) / 1000, true))
      startInitialized.current = true
    }
    playerBody.current?.focus({ preventScroll: true })
    setExportMessage(null)
    setEditing(true)
  }

  const mark = (edge: 'start' | 'end') => {
    const position = player.current?.position()
    if (position == null) return
    const ms = Math.min(Math.round(position * 1000), durationMs)
    if (edge === 'start') {
      const from = Math.min(ms, durationMs - MIN_TRIM_MILLISECONDS)
      const to = parseMediaTime(end)
      if (to === null || Math.round(to * 1000) < from + MIN_TRIM_MILLISECONDS || to > duration) {
        setEnd(formatMediaTime((from + MIN_TRIM_MILLISECONDS) / 1000, true))
      }
      changeRange('start', formatMediaTime(from / 1000, true))
    } else {
      const to = Math.max(ms, MIN_TRIM_MILLISECONDS)
      const from = parseMediaTime(start)
      if (from === null || Math.round(from * 1000) > to - MIN_TRIM_MILLISECONDS) {
        setStart(formatMediaTime((to - MIN_TRIM_MILLISECONDS) / 1000, true))
      }
      changeRange('end', formatMediaTime(to / 1000, true))
    }
  }

  const handleEditorKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!editing || !ready || exporting || preparing || event.defaultPrevented ||
      event.nativeEvent.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
    const key = event.key.toLowerCase()
    if (key !== 'i' && key !== 'o') return
    event.preventDefault()
    event.stopPropagation()
    mark(key === 'i' ? 'start' : 'end')
  }

  const prepare = async (compatible = false, position = 0) => {
    setReady(false)
    setPreviewing(false)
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

  useEffect(() => {
    const run = exportRun.current
    if (!exporting || !run) return
    let current = true
    let timer: number | undefined
    const read = async () => {
      try {
        const state = await call(api => api.getSteamClipExportState({ id: clip.id, revision: run.revision }))
        if (current) {
          setExportState(state)
          setProgressUnavailable(false)
        }
      } catch {
        if (current) {
          setExportState(null)
          setProgressUnavailable(true)
        }
      } finally {
        if (current) timer = window.setTimeout(() => void read(), 250)
      }
    }
    void read()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [clip.id, exporting])

  const save = async () => {
    if (!prepared || exportRun.current || ((background || editing) && !range)) return
    player.current?.stopPreview()
    const run: ExportRun = { revision: prepared.revision, cancelRequested: false }
    exportRun.current = run
    setExporting(true)
    setExportState(null)
    setProgressUnavailable(false)
    setError(null)
    setExportMessage(null)
    try {
      const result = await call(api => api.exportSteamClip({ id: clip.id, revision: run.revision, range: editing ? range ?? undefined : undefined }))
      if (result) setExportMessage(`已导出 ${result.fileName}`)
      else if (run.cancelRequested) setExportMessage('已取消导出')
    } catch (error) {
      setError(message(error))
    } finally {
      exportRun.current = null
      setExporting(false)
      setCancelling(false)
    }
  }

  const cancelExport = async () => {
    const run = exportRun.current
    if (!run || run.cancelRequested || !exportState?.cancellable) return
    run.cancelRequested = true
    setCancelling(true)
    try {
      const accepted = await call(api => api.cancelSteamClipExport({ id: clip.id, revision: run.revision }))
      if (accepted || exportRun.current !== run) return
    } catch (error) {
      if (exportRun.current !== run) return
      setError(message(error))
    }
    run.cancelRequested = false
    setCancelling(false)
  }

  return (
    <Modal label={`${clip.gameName} 的${background ? '后台录像' : '剪辑'}`} className={editing ? 'clip-player clip-trimmed' : 'clip-player'} onClose={() => {
      if (!preparing && !exporting) onClose()
    }}>
      <div className="clip-player-body" ref={playerBody} tabIndex={-1} onKeyDown={handleEditorKey}>
        <header className="clip-player-header">
          <div>
            <h2>{clip.gameName}</h2>
            <p>{formatCapturedAt(clip.capturedAt)} · {formatDuration(clip.durationSeconds)}</p>
          </div>
          <button aria-label="关闭播放器" onClick={onClose} disabled={preparing || exporting}><XIcon size={18} /></button>
        </header>
        {prepared
          ? <ClipPlayback key={prepared.revision} ref={player} clip={clip} prepared={prepared}
              initialTime={initialTime} showProgress={!editing} onPosition={editing ? setPlayhead : undefined}
              onReady={() => setReady(true)} onPreviewChange={setPreviewing}
              onError={() => {
                setReady(false)
                setError('播放器无法打开这份视频。')
              }} onFallback={position => {
                if (prepared.stream?.compatible) {
                  setPrepared(null)
                  setReady(false)
                  setPreviewing(false)
                  setError('无法读取或转换这段录像。请确认录像分片仍可访问。')
                } else void prepare(true, position)
              }} />
          : <ClipCover clip={clip} />}
        {editing && <ClipTrimEditor durationMs={durationMs} start={start} end={end} position={playhead}
          range={range} disabled={preparing || exporting} canMark={ready} onChange={changeRange} onMark={mark}
          onSeek={(time, pause) => player.current?.seekTo(time, pause)} />}
        {preparing && <p role="status">正在准备预览…</p>}
        {error && <p role="alert">{error}</p>}
        {exportMessage && <p role="status">{exportMessage}</p>}
        {exporting && <div className="clip-export-status">
          <div className="clip-export-header">
            <p role="status">{cancelling ? '正在取消导出…'
              : exportState ? EXPORT_STAGES[exportState.stage]
                : progressUnavailable ? '暂时无法读取导出进度，正在重试…' : '正在准备导出…'}</p>
            {exportState?.cancellable && !cancelling && <button onClick={() => void cancelExport()}>取消导出</button>}
          </div>
          {exportState?.stage === 'converting' && !cancelling && <div className="clip-export-progress">
            <progress max={1} value={exportState.progress ?? undefined} aria-label="视频转换进度" />
            {exportState.progress !== null && <span>{Math.floor(exportState.progress * 100)}%</span>}
          </div>}
        </div>}
        {!exporting && <div className="clip-actions">
          {!prepared && !preparing && <button className="primary" onClick={() => void prepare()}>
            <PlayIcon size={18} /> 播放
          </button>}
          {preparing && <button onClick={() => void call(api => api.cancelSteamClip()).catch(error => setError(message(error)))}>取消准备</button>}
          {prepared && !editing && durationMs >= MIN_TRIM_MILLISECONDS && <button onClick={openEditor}>
            <ScissorsIcon size={18} /> 裁剪片段
          </button>}
          {editing && <>
            <button onClick={() => {
              player.current?.stopPreview()
              setExportMessage(null)
              setEditing(false)
            }} disabled={preparing}>收起裁剪</button>
            <button aria-pressed={previewing} disabled={!ready || !range || preparing} onClick={() => {
              if (previewing) player.current?.stopPreview()
              else if (range) setError(player.current?.previewRange(range) ? null : '视频还在加载，请稍后预览。')
            }}><PlayIcon size={18} /> {previewing ? '暂停选段' : '预览选段'}</button>
          </>}
          {prepared && (!background || editing) && <button className="primary" onClick={() => void save()}
            disabled={editing && !range}>
            <DownloadSimpleIcon size={18} /> {editing ? '导出选段 MP4' : '导出 MP4'}
          </button>}
        </div>}
      </div>
    </Modal>
  )
}

export function SteamClips({ initialKind = 'clip', scope }: {
  initialKind?: SteamMediaKind
  scope?: { readonly gameId: string; readonly accountId?: string }
} = {}) {
  const [catalog, setCatalog] = useState<SteamClipCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [game, setGame] = useState('')
  const [account, setAccount] = useState('')
  const [globalKind, setKind] = useState<SteamMediaKind>(initialKind)
  const [selected, setSelected] = useState<SteamClipSummary | null>(null)
  const kind = scope ? initialKind : globalKind
  const gameId = scope?.gameId ?? game
  const accountId = scope ? scope.accountId : account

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
      visible: clips.filter(clip =>
        (!gameId || clip.gameId === gameId) && (!accountId || (clip.accountId ?? 'custom') === accountId))
    }
  }, [catalog, gameId, accountId, kind])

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
  const activeClip = selected && (!scope || visible.some(clip => clip.id === selected.id)) ? selected : null

  return (
    <section aria-label={scope ? `游戏${itemType}` : 'Steam 录像'}>
      {!scope && <div className="clip-tabs" role="group" aria-label="录像类型">
        <button aria-pressed={kind === 'clip'} onClick={() => changeKind('clip')}>已保存剪辑{counts ? ` · ${counts.clip}` : ''}</button>
        <button aria-pressed={kind === 'background'} onClick={() => changeKind('background')}>后台录像{counts ? ` · ${counts.background}` : ''}</button>
      </div>}
      <div className={scope ? 'clip-toolbar clip-detail-toolbar' : 'clip-toolbar'}>
        {!scope && <div className="clip-filters">
          <label>游戏 <select value={game} onChange={event => setGame(event.target.value)} disabled={!games.size}>
            <option value="">全部游戏</option>
            {[...games].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>账号 <select value={account} onChange={event => setAccount(event.target.value)} disabled={!accounts.size}>
            <option value="">全部账号</option>
            {[...accounts].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
        </div>}
        <div className="clip-actions">
          <button onClick={() => void refresh('scan')} disabled={loading}><ArrowClockwiseIcon size={18} /> 刷新</button>
          {!scope && <button onClick={() => void refresh('pick')} disabled={loading}><FolderOpenIcon size={18} /> 选择录像目录</button>}
          {!scope && catalog?.hasCustomFolder && <button onClick={() => void refresh('clear')} disabled={loading}>移除自选目录</button>}
        </div>
      </div>
      {loading && <p className="panel-note" role="status">{scope ? `正在读取此游戏的${itemType}…` : '正在读取 Steam 录像…'}</p>}
      {error && <p className="panel-note" role="alert">{error}</p>}
      {!scope && !!catalog?.unreadableFolders && <p className="panel-note" role="status">有 {catalog.unreadableFolders} 个 Steam 来源或录制目录暂时无法访问。</p>}
      {!loading && !error && visible.length === 0 && (
        <div className="empty-state">
          <FilmStripIcon size={35} />
          <h2>{scope
            ? `此${scope.accountId ? '账号' : '游戏'}暂无${itemType}`
            : counts?.[kind] ? `没有符合筛选的${itemType}` : `没有找到${itemType}`}</h2>
          {!scope && !counts?.[kind] && <p>如果修改过录制位置，请选择「Steam → 设置 → 游戏录像」里的录制目录。</p>}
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
      {activeClip && <ClipPlayer key={activeClip.id} clip={activeClip} onClose={() => setSelected(null)} />}
    </section>
  )
}
