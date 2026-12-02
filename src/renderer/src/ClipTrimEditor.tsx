import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { MagnifyingGlassMinusIcon, MagnifyingGlassPlusIcon } from '@phosphor-icons/react'
import { formatMediaTime, parseMediaTime, type SteamMediaRange } from '@shared/steam-clip'
import { MIN_TIMELINE_SPAN, positionTimeline, timelineTicks, zoomTimeline, type TimelineWindow } from './clip-timeline'

export const MIN_TRIM_MILLISECONDS = 100

const THUMB_RADIUS = 8
const timelineStyle = { '--thumb-size': `${2 * THUMB_RADIUS}px` } as CSSProperties

function TimelineSlider({ label, value, view, kind, enabled = true, onChange }: {
  label: string
  value: number
  view: TimelineWindow
  kind: 'start' | 'end' | 'playhead'
  enabled?: boolean
  onChange: (ms: number, committed: boolean) => void
}) {
  const activePointer = useRef<number | null>(null)
  const end = view.start + view.span
  const moveToPointer = (event: PointerEvent<HTMLInputElement>, committed: boolean) => {
    const track = event.currentTarget.getBoundingClientRect()
    const width = track.width - 2 * THUMB_RADIUS
    if (width <= 0) return
    const proportion = (event.clientX - track.left - THUMB_RADIUS) / width
    onChange(view.start + Math.round(Math.max(0, Math.min(1, proportion)) * view.span), committed)
  }

  return (
    <input className={`clip-timeline-slider clip-timeline-${kind}`} type="range" min={view.start}
      max={end} step={1} value={Math.max(view.start, Math.min(value, end))}
      data-outside={value < view.start || value > end} disabled={!enabled}
      aria-label={label} aria-valuetext={formatMediaTime(value / 1000, true)}
      onChange={event => onChange(Number(event.currentTarget.value), activePointer.current === null)}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || event.currentTarget.matches(':disabled')) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        activePointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        moveToPointer(event, false)
      }}
      onPointerMove={event => {
        if (activePointer.current === event.pointerId && (event.buttons & 1)) moveToPointer(event, false)
      }}
      onPointerUp={event => {
        if (activePointer.current !== event.pointerId) return
        activePointer.current = null
        moveToPointer(event, true)
      }}
      onLostPointerCapture={event => {
        if (activePointer.current === event.pointerId) activePointer.current = null
      }} />
  )
}

export function ClipTrimEditor({
  durationMs, start, end, position, range, disabled, canMark, onChange, onMark, onSeek
}: {
  durationMs: number
  start: string
  end: string
  position: number
  range: SteamMediaRange | null
  disabled: boolean
  canMark: boolean
  onChange: (edge: 'start' | 'end', value: string) => void
  onMark: (edge: 'start' | 'end') => void
  onSeek: (seconds: number, pause?: boolean) => void
}) {
  const [view, setView] = useState<TimelineWindow>({ start: 0, span: durationMs })
  const timeline = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const viewEnd = view.start + view.span
  const zoomed = view.span < durationMs
  const startMs = Math.round((parseMediaTime(start) ?? 0) * 1000)
  const endMs = Math.round((parseMediaTime(end) ?? durationMs / 1000) * 1000)
  const playheadMs = Math.min(durationMs, Math.round(position * 1000))
  const playheadVisible = playheadMs >= view.start && playheadMs <= viewEnd
  const ticks = timelineTicks(view)
  const percent = (ms: number) => 100 * Math.max(0, Math.min(1, (ms - view.start) / view.span))
  const moveEdge = (edge: 'start' | 'end', value: number, committed: boolean) => {
    const boundary = edge === 'start'
      ? Math.min(value, Math.max(0, Math.min(durationMs, endMs) - MIN_TRIM_MILLISECONDS))
      : Math.max(value, Math.min(durationMs, startMs + MIN_TRIM_MILLISECONDS))
    const seconds = boundary / 1000
    onChange(edge, formatMediaTime(seconds, true))
    if (committed) onSeek(seconds, true)
  }
  const changeZoom = (scale: number) => {
    setView(current => {
      const center = current.start + current.span / 2
      const anchor = playheadVisible ? playheadMs : center
      return zoomTimeline(current, durationMs, scale, anchor, 0.5)
    })
  }

  const handleWheel = useEffectEvent((event: WheelEvent, bounds: DOMRect) => {
    if (disabled) return
    const delta = event.deltaY || event.deltaX
    if (delta === 0 || bounds.width <= 2 * THUMB_RADIUS) return
    if (!event.ctrlKey && !zoomed) return
    event.preventDefault()
    const pixels = delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.width : 1)
    if (event.ctrlKey) {
      const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left - THUMB_RADIUS) / (bounds.width - 2 * THUMB_RADIUS)))
      const scale = 2 ** Math.max(-1, Math.min(1, pixels / 125))
      setView(current => zoomTimeline(current, durationMs, scale, current.start + current.span * fraction, fraction))
    } else {
      setView(current => positionTimeline(current.start + pixels * current.span / bounds.width, current.span, durationMs))
    }
  })
  useEffect(() => {
    const element = timeline.current
    const trackElement = track.current
    if (!element || !trackElement) return
    const wheel = (event: WheelEvent) => handleWheel(event, trackElement.getBoundingClientRect())
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [])

  return (
    <fieldset className="clip-range" disabled={disabled}>
      <legend className="clip-range-legend">裁剪时间轴</legend>
      <div className="clip-timeline-toolbar">
        <div className="clip-timeline-title">
          <strong aria-hidden="true">裁剪时间轴</strong>
          <span className="clip-timeline-window" aria-label="可见时间范围">
            {formatMediaTime(view.start / 1000, true)}–{formatMediaTime(viewEnd / 1000, true)}
          </span>
        </div>
        <div className="clip-timeline-zoom">
          <span>Ctrl + 滚轮</span>
          <div className="clip-timeline-zoom-buttons" role="group" aria-label="时间轴缩放">
            <button aria-label="缩小时间轴" title="缩小时间轴" disabled={!zoomed} onClick={() => changeZoom(2)}>
              <MagnifyingGlassMinusIcon size={17} aria-hidden />
            </button>
            <button aria-label="放大时间轴" title="放大时间轴" disabled={view.span <= MIN_TIMELINE_SPAN} onClick={() => changeZoom(0.5)}>
              <MagnifyingGlassPlusIcon size={17} aria-hidden />
            </button>
            <button disabled={!zoomed} onClick={() => setView({ start: 0, span: durationMs })}>全览</button>
          </div>
        </div>
      </div>
      <div className="clip-trim-timeline" ref={timeline} style={timelineStyle}>
        <div className="clip-timeline-ruler" aria-hidden="true">
          {ticks.map(tick => {
            const left = percent(tick)
            const alignment = left < 7 ? 'first' : left > 93 ? 'last' : 'middle'
            return <span key={tick} data-align={alignment} style={{ left: `${left}%` }}>
              {formatMediaTime(tick / 1000, true)}
            </span>
          })}
        </div>
        <div className="clip-timeline-labels" aria-hidden="true">
          <span>起点</span><span>播放</span><span>终点</span>
        </div>
        <div className="clip-timeline-track" ref={track}>
          <div className="clip-timeline-band" aria-hidden="true">
            {ticks.map(tick => <span className="clip-timeline-guide" key={tick} style={{ left: `${percent(tick)}%` }} />)}
            {range && endMs > view.start && startMs < viewEnd && <div className="clip-trim-selection" style={{
              left: `${percent(startMs)}%`, right: `${100 - percent(endMs)}%`
            }} />}
            {canMark && playheadVisible && <span className="clip-timeline-cursor" style={{ left: `${percent(playheadMs)}%` }} />}
          </div>
          <TimelineSlider label="拖动裁剪起点" kind="start" value={startMs} view={view}
            enabled={canMark} onChange={(value, committed) => moveEdge('start', value, committed)} />
          <TimelineSlider label="裁剪时间轴播放位置" kind="playhead" value={playheadMs} view={view}
            enabled={canMark} onChange={value => onSeek(value / 1000)} />
          <TimelineSlider label="拖动裁剪终点" kind="end" value={endMs} view={view}
            enabled={canMark} onChange={(value, committed) => moveEdge('end', value, committed)} />
        </div>
      </div>
      {zoomed && <div className="clip-timeline-navigation">
        <label>全片导航 <input type="range" min={0} max={durationMs - view.span} step={1} value={view.start}
          aria-label="平移时间轴" aria-valuetext={formatMediaTime(view.start / 1000, true)}
          onChange={event => setView(positionTimeline(Number(event.currentTarget.value), view.span, durationMs))} /></label>
        <button onClick={() => setView(positionTimeline(playheadMs - view.span / 2, view.span, durationMs))}>
          定位播放位置
        </button>
      </div>}
      <div className="clip-trim-fields">
        <div className="clip-trim-field">
          <label>起点时间 <input value={start} onChange={event => onChange('start', event.currentTarget.value)}
            spellCheck={false} /></label>
          <button onClick={() => onMark('start')} disabled={!canMark} aria-keyshortcuts="I">
            设为起点 <kbd aria-hidden="true">I</kbd>
          </button>
        </div>
        <div className="clip-trim-field">
          <label>终点时间 <input value={end} onChange={event => onChange('end', event.currentTarget.value)}
            spellCheck={false} /></label>
          <button onClick={() => onMark('end')} disabled={!canMark} aria-keyshortcuts="O">
            设为终点 <kbd aria-hidden="true">O</kbd>
          </button>
        </div>
        {range && <p className="clip-trim-duration">
          已选 <strong>{formatMediaTime(range.endSeconds - range.startSeconds, true)}</strong>
        </p>}
      </div>
      {!range && <p className="clip-trim-error">
        请输入 0:00–{formatMediaTime(durationMs / 1000, true)} 内的起止时间，至少相差 0.1 秒。
      </p>}
    </fieldset>
  )
}
