export interface TimelineWindow {
  start: number
  span: number
}

export const MIN_TIMELINE_SPAN = 1000

export function positionTimeline(start: number, span: number, duration: number): TimelineWindow {
  const visibleMs = Math.max(Math.min(MIN_TIMELINE_SPAN, duration), Math.min(duration, Math.round(span)))
  return { start: Math.max(0, Math.min(duration - visibleMs, Math.round(start))), span: visibleMs }
}

export function zoomTimeline(
  view: TimelineWindow, duration: number, scale: number, time: number, anchor: number
): TimelineWindow {
  const { span } = positionTimeline(0, view.span * scale, duration)
  if (span === view.span) return view
  return positionTimeline(time - span * anchor, span, duration)
}

const TICK_INTERVALS = [
  100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000,
  60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000
]

export function timelineTicks({ start, span }: TimelineWindow): number[] {
  const minimum = span / 5
  const step = TICK_INTERVALS.find(interval => interval >= minimum) ?? Math.ceil(minimum / 3_600_000) * 3_600_000
  const first = Math.ceil(start / step) * step
  const end = start + span
  const ticks: number[] = []
  for (let time = first; time <= end; time += step) ticks.push(time)
  return ticks
}
