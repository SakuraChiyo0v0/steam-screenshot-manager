import { createHash } from 'node:crypto'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isInsideRoot } from '@core/library/asset-paths'
import { AppError } from '@shared/errors'
import { mediaRange, type SteamClipState, type SteamFragmentStream, type SteamMediaKind, type SteamMediaRange } from '@shared/steam-clip'

const CLIP_DIR = /^clip_(\d{1,20})_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/
const BACKGROUND_DIR = /^bg_(\d{1,20})_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_\d+)?$/
const SESSION_DIR = /^(?:fg|bg)_\d{1,20}_\d{8}_\d{6}(?:_\d+)?$/
const CHUNK = /^chunk-stream([01])-(\d{5,})\.m4s$/
const MANIFEST_LIMIT = 1024 * 1024

export interface ClipFolder {
  readonly path: string
  readonly kind: SteamMediaKind
  readonly accountId: string | null
  readonly accountName: string
  readonly steamRoot?: string
}

export interface SteamClip {
  readonly id: string
  readonly folder: ClipFolder
  readonly name: string
  readonly directory: string
  readonly gameId: string
  readonly capturedAt: string
  readonly durationSeconds: number | null
  readonly sourceStartSeconds: number | null
  readonly state: SteamClipState
  readonly hasCover: boolean
}

export interface ClipSession {
  readonly directory: string
  readonly startSeconds: number
  readonly durationSeconds: number
  readonly segmentSeconds: number | null
  readonly tracks: string[][]
  readonly mimeTypes?: readonly string[]
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

async function optionalStat(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

async function localDirectory(root: string, path: string): Promise<string | null> {
  if (!(await optionalStat(path))?.isDirectory()) return null
  const resolved = await realpath(path)
  return isInsideRoot(root, resolved) ? resolved : null
}

export async function steamClipsDirectory(root: string, ...segments: string[]): Promise<string | null> {
  let canonicalRoot: string
  try {
    canonicalRoot = await realpath(root)
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
  if (segments.length === 0) return localDirectory(canonicalRoot, canonicalRoot)
  let current = canonicalRoot
  for (const segment of segments) {
    const next = await localDirectory(canonicalRoot, join(current, segment))
    if (!next) return null
    current = next
  }
  return current
}

async function readManifest(file: string): Promise<string | null> {
  const info = await optionalStat(file)
  if (!info?.isFile() || info.size === 0 || info.size > MANIFEST_LIMIT) return null
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return bytesRead === info.size ? buffer.toString('utf8', 0, bytesRead) : null
  } finally {
    await handle.close()
  }
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}\\s*=\\s*(["'])([^"']*)\\1`).exec(tag)?.[2]
}

function parseDashTime(value: string | undefined): number {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value ?? '')
  if (!match || !(match[1] || match[2] || match[3])) return Number.NaN
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0)
  return Number.isFinite(seconds) ? seconds : Number.NaN
}

function readFixedTemplate(templates: string[], trackCount: number): { seconds: number; first: number } | null {
  if (templates.length !== trackCount) return null
  const values = templates.map(tag => ({
    seconds: Number(attribute(tag, 'duration')) / Number(attribute(tag, 'timescale') ?? 1),
    first: Number(attribute(tag, 'startNumber') ?? 1)
  }))
  const { seconds, first } = values[0]
  return Number.isFinite(seconds) && seconds > 0 && Number.isSafeInteger(first) && first >= 0 &&
    values.every(entry => entry.seconds === seconds && entry.first === first)
    ? { seconds, first }
    : null
}

async function inspectSession(
  root: string,
  directory: string,
  kind: SteamMediaKind
): Promise<{ state: SteamClipState; session?: ClipSession }> {
  if (kind === 'clip') {
    const video = await localDirectory(root, join(directory, 'video'))
    if (!video) return { state: 'incomplete' }
    const sessions = (await readdir(video, { withFileTypes: true }))
      .filter(entry => entry.isDirectory() && SESSION_DIR.test(entry.name))
    if (sessions.length === 0) return { state: 'incomplete' }
    if (sessions.length !== 1) return { state: 'unsupported' }
    const single = await localDirectory(root, join(video, sessions[0].name))
    if (!single) return { state: 'incomplete' }
    directory = single
  }
  const manifest = await readManifest(join(directory, 'session.mpd'))
  if (!manifest) return { state: 'incomplete' }
  const header = /<MPD\b[^>]*>/.exec(manifest)?.[0] ?? ''
  const periods = manifest.match(/<Period(?:\s[^>]*)?>/g) ?? []
  const type = attribute(header, 'type')
  if (type === 'dynamic' && kind === 'background') return { state: 'recording' }
  if (type !== 'static' || periods.length !== 1) return { state: 'unsupported' }
  const startSeconds = parseDashTime(attribute(periods[0], 'start') ?? 'PT0S')
  const durationSeconds = parseDashTime(attribute(header, 'mediaPresentationDuration'))
  if (!Number.isFinite(startSeconds) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return { state: 'unsupported' }
  }

  const files = await readdir(directory, { withFileTypes: true })
  const regular = new Set(files.filter(entry => entry.isFile()).map(entry => entry.name))
  const hasAudio = /\b(?:contentType\s*=\s*["']audio["']|mimeType\s*=\s*["']audio\/mp4["'])/.test(manifest)
  const templates = manifest.match(/<SegmentTemplate\b[^>]*>/g) ?? []
  // 当前支持 Steam 已实测的连续时间戳布局。带其他映射口径的清单不能按原时间戳寻址。
  if (templates.some(tag => Number(attribute(tag, 'presentationTimeOffset') ?? 0) !== 0)) {
    return { state: 'unsupported' }
  }
  const fixed = readFixedTemplate(templates, hasAudio ? 2 : 1)
  if (kind === 'background' && !fixed) return { state: 'unsupported' }
  const tracks: string[][] = []
  let streamable = fixed !== null
  for (const index of hasAudio ? [0, 1] : [0]) {
    const init = `init-stream${index}.m4s`
    const chunks = [...regular].flatMap(name => {
      const match = CHUNK.exec(name)
      return match && Number(match[1]) === index ? [{ name, number: Number(match[2]) }] : []
    }).sort((a, b) => a.number - b.number)
    if (!regular.has(init) || chunks.length === 0 || chunks.some((chunk, i) =>
      !Number.isSafeInteger(chunk.number) || (i > 0 && chunk.number !== chunks[i - 1].number + 1)
    )) return { state: 'incomplete' }
    if (kind === 'background' && fixed && (
      chunks[0].number !== fixed.first || chunks.length < Math.ceil(durationSeconds / fixed.seconds)
    )) return { state: 'incomplete' }
    streamable &&= chunks[0].number === fixed?.first
    tracks.push([init, ...chunks.map(chunk => chunk.name)])
  }
  const representations = manifest.match(/<Representation\b[^>]*>/g) ?? []
  const mimeTypes = streamable && representations.length === tracks.length
    ? tracks.map((_, index) => {
        const representation = representations.find(tag => attribute(tag, 'id') === String(index)) ?? ''
        const mime = index === 0 ? 'video/mp4' : 'audio/mp4'
        const codec = attribute(representation, 'codecs') ?? ''
        return attribute(representation, 'mimeType') === mime && /^[a-z0-9.]{1,64}$/i.test(codec)
          ? `${mime}; codecs="${codec}"` : ''
      })
    : []
  const session = { directory, startSeconds, durationSeconds, segmentSeconds: fixed?.seconds ?? null, tracks }
  return { state: 'ready', session: mimeTypes.length && mimeTypes.every(Boolean) ? { ...session, mimeTypes } : session }
}

export async function scanClipFolders(folders: readonly ClipFolder[]): Promise<{ clips: SteamClip[]; unreadableFolders: number }> {
  const clips: SteamClip[] = []
  let unreadableFolders = 0
  for (const source of folders) {
    try {
      // Windows 的 8.3 短路径与路径别名必须先展开，再和真实子目录做边界比较。
      const folder = { ...source, path: await realpath(source.path) }
      const entries = await readdir(folder.path, { withFileTypes: true })
      for (const entry of entries) {
        const name = (folder.kind === 'clip' ? CLIP_DIR : BACKGROUND_DIR).exec(entry.name)
        if (!name || !entry.isDirectory()) continue
        const instant = `${name[2]}-${name[3]}-${name[4]}T${name[5]}:${name[6]}:${name[7]}Z`
        const timestamp = new Date(instant)
        if (!Number.isFinite(timestamp.getTime()) || timestamp.toISOString().replace('.000Z', 'Z') !== instant) continue
        const directory = await localDirectory(folder.path, join(folder.path, entry.name)).catch(() => null)
        if (!directory) continue
        const inspection = await inspectSession(folder.path, directory, folder.kind).catch(() => ({ state: 'incomplete' as const, session: undefined }))
        const hasCover = Boolean((await optionalStat(join(directory, 'thumbnail.jpg')).catch(() => null))?.isFile())
        const id = createHash('sha256').update(process.platform === 'win32' ? directory.toLowerCase() : directory).digest('hex')
        clips.push({
          id, folder, name: entry.name, directory, gameId: name[1], capturedAt: timestamp.toISOString(),
          durationSeconds: inspection.session?.durationSeconds ?? null,
          sourceStartSeconds: inspection.session?.startSeconds ?? null, state: inspection.state, hasCover
        })
      }
    } catch {
      unreadableFolders += 1
    }
  }
  clips.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.id.localeCompare(b.id))
  return { clips, unreadableFolders }
}

export async function readClipSession(clip: SteamClip): Promise<ClipSession> {
  const directory = await localDirectory(clip.folder.path, join(clip.folder.path, clip.name))
  if (!directory || directory !== clip.directory) throw new AppError('CLIP_UNAVAILABLE')
  const { session } = await inspectSession(clip.folder.path, directory, clip.folder.kind)
  // 已显示的时间零点发生变化时，旧选择会指向不同的画面，必须刷新后重新选段。
  if (!session || session.startSeconds !== clip.sourceStartSeconds ||
    (clip.folder.kind === 'clip' && session.durationSeconds !== clip.durationSeconds)) {
    throw new AppError('CLIP_UNAVAILABLE')
  }
  return session
}

export function selectClipTracks(session: ClipSession, range?: SteamMediaRange, kind: SteamMediaKind = 'background'): {
  start: number
  duration: number
  tracks: string[][]
} {
  if (!range) return { start: session.startSeconds, duration: session.durationSeconds, tracks: session.tracks }
  if (!mediaRange(range.startSeconds, range.endSeconds, session.durationSeconds)) throw new AppError('CLIP_RANGE_INVALID')
  // 已保存的剪辑可能从分片中间开始，也可能没有固定分片长度。保留它的输入分片以正确寻找关键帧。
  if (kind === 'clip') return {
    start: session.startSeconds + range.startSeconds,
    duration: range.endSeconds - range.startSeconds,
    tracks: session.tracks
  }
  return selectClipWindow(session, range.startSeconds, range.endSeconds)
}

export function selectClipWindow(
  session: ClipSession, startSeconds: number, endSeconds: number, includeLead = true
): ReturnType<typeof selectClipTracks> {
  const segment = session.segmentSeconds
  if (!segment) throw new AppError('CLIP_RANGE_INVALID')
  // 分片数组从保留区间的首个编号开始。两侧多带分片供关键帧解码和音频对齐。
  const first = Math.max(0, Math.floor(startSeconds / segment) - (includeLead ? 1 : 0))
  const lastExclusive = Math.ceil(endSeconds / segment) + 1
  return {
    start: session.startSeconds + startSeconds,
    duration: endSeconds - startSeconds,
    tracks: session.tracks.map(track => [track[0], ...track.slice(first + 1, lastExclusive + 1)])
  }
}

export function clipFragmentStream(session: ClipSession, selection: ReturnType<typeof selectClipTracks>, background: boolean): SteamFragmentStream | null {
  const { mimeTypes, segmentSeconds } = session
  if (!mimeTypes || !segmentSeconds || segmentSeconds > 8) return null
  const video = selection.tracks[0]
  const first = session.tracks[0].indexOf(video[1]) - 1
  if (first < 0) return null
  const sessionFirst = background
    ? session.startSeconds
    : Math.floor(session.startSeconds / segmentSeconds) * segmentSeconds
  return {
    start: selection.start, duration: selection.duration, segmentSeconds,
    firstSegmentStart: sessionFirst + first * segmentSeconds,
    segmentCount: Math.min(...selection.tracks.map(track => track.length)) - 1, mimeTypes
  }
}

export async function clipFragmentPath(directory: string, file: string): Promise<string> {
  const path = join(directory, file)
  const info = await lstat(path)
  const actual = await realpath(path)
  if (!info.isFile() || info.size === 0 || !isInsideRoot(directory, actual)) throw new AppError('CLIP_UNAVAILABLE')
  return actual
}

export async function clipCoverPath(clip: SteamClip): Promise<string | null> {
  const file = join(clip.directory, 'thumbnail.jpg')
  if (!(await optionalStat(file))?.isFile()) return null
  const resolved = await realpath(file)
  return isInsideRoot(clip.folder.path, resolved) ? resolved : null
}
