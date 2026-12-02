export type SteamClipState = 'ready' | 'incomplete' | 'unsupported' | 'recording'
export type SteamMediaKind = 'clip' | 'background'

export interface SteamMediaRange {
  readonly startSeconds: number
  readonly endSeconds: number
}

export interface SteamClipSummary {
  readonly id: string
  readonly kind: SteamMediaKind
  readonly gameId: string
  readonly gameName: string
  readonly accountId: string | null
  readonly accountName: string
  readonly capturedAt: string
  readonly durationSeconds: number | null
  readonly sourceStartSeconds: number | null
  readonly coverUrl: string | null
  readonly state: SteamClipState
}

export interface SteamClipCatalog {
  readonly clips: SteamClipSummary[]
  readonly hasCustomFolder: boolean
  readonly unreadableFolders: number
}

export interface SteamFragmentStream {
  readonly start: number
  readonly duration: number
  readonly firstSegmentStart: number
  readonly segmentSeconds: number
  readonly segmentCount: number
  readonly mimeTypes: readonly string[]
  readonly compatible?: true
}

export const STEAM_COMPATIBLE_WINDOW_SECONDS = 4

export type SteamClipPlayback = { revision: string } & (
  | { videoUrl: string; stream?: never }
  | { stream: SteamFragmentStream; videoUrl?: never }
)

export interface SteamClipExportTarget {
  readonly id: string
  readonly revision: string
}

export interface SteamClipExportState {
  readonly stage: 'choosing' | 'converting' | 'verifying' | 'saving'
  /** 已编码的选段比例，转换前或其他阶段为 null。 */
  readonly progress: number | null
  readonly cancellable: boolean
}

export function steamFragmentUrl(id: string, revision: string, track: number, fragment: number): string {
  return `ssm-asset://clip-fragment/${id}/${track}/${fragment}?v=${revision}`
}

export const STEAM_CLIP_ID = /^[a-f0-9]{64}$/

export function steamClipUrl(kind: 'cover' | 'video', id: string, revision?: string): string {
  return `ssm-asset://clip-${kind}/${id}${revision ? `?v=${revision}` : ''}`
}

export function mediaRange(start: unknown, end: unknown, limit: number): SteamMediaRange | null {
  if (typeof start !== 'number' || typeof end !== 'number' ||
    !Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
    end > limit || end - start + 1e-9 < 0.1) return null
  return { startSeconds: start, endSeconds: end }
}

export function parseMediaTime(value: string): number | null {
  const parts = value.trim().split(':')
  if (parts.length > 3 || !parts.every((part, i) =>
    (i === parts.length - 1 ? /^\d+(?:\.\d{1,3})?$/ : /^\d+$/).test(part)
  )) return null
  const values = parts.map(Number)
  if (values.slice(1).some(part => part >= 60)) return null
  const seconds = values.reduce((total, part) => total * 60 + part, 0)
  return Number.isFinite(seconds) ? seconds : null
}

export function formatMediaTime(seconds: number, precise = false): string {
  const ms = precise ? Math.round(seconds * 1000) : Math.round(seconds) * 1000
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const remaining = String(total % 60).padStart(2, '0')
  const fraction = ms % 1000 ? `.${String(ms % 1000).padStart(3, '0').replace(/0+$/, '')}` : ''
  return (hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remaining}` : `${minutes}:${remaining}`) + fraction
}
