import { execFile, spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { missingMediaTools, verifyMediaTools, type MediaTools } from '@core/media/ffmpeg-tools'
import { AppError } from '@shared/errors'
import type { SteamMediaRange } from '@shared/steam-clip'
import { clipFragmentPath, readClipSession, selectClipTracks, selectClipWindow, type ClipSession, type SteamClip } from './clips'

const TEMP_FILES = ['video.fmp4', 'audio.fmp4', 'preview.mp4'] as const
const runFile = promisify(execFile)
type ClipMp4Format = 'export' | 'preview' | 'fragment'

async function* readTrack(
  directory: string,
  files: readonly string[],
  signal: AbortSignal
): AsyncGenerator<Buffer> {
  for (const name of files) {
    signal.throwIfAborted()
    const path = await clipFragmentPath(directory, name)
    const stream = createReadStream(path, { signal })
    for await (const chunk of stream) yield chunk as Buffer
  }
}

async function convert(
  tools: MediaTools,
  folder: string,
  start: number,
  duration: number,
  hasAudio: boolean,
  signal: AbortSignal,
  format: ClipMp4Format
): Promise<void> {
  const compatiblePreview = format !== 'export'
  const input = (name: string) => [
    '-protocol_whitelist', 'file', '-f', 'mov',
    '-seek_timestamp', '1', '-ss', start.toFixed(6), '-i', join(folder, name)
  ]
  const scale = compatiblePreview
    ? "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror',
    ...input('video.fmp4'), ...(hasAudio ? input('audio.fmp4') : []),
    '-map', '0:v:0', ...(hasAudio ? ['-map', '1:a:0', '-c:a', 'aac', '-shortest'] : []),
    '-t', duration.toFixed(6), '-c:v', 'libx264', '-preset', compatiblePreview ? 'ultrafast' : 'veryfast',
    '-crf', compatiblePreview ? '23' : '20', '-vf', scale, '-pix_fmt', 'yuv420p',
    ...(format === 'fragment' ? [
      '-r', '30', '-profile:v', 'baseline', '-level:v', '3.1',
      '-maxrate', '8M', '-bufsize', '16M',
      '-movflags', '+empty_moov+frag_keyframe+default_base_moof'
    ] : ['-movflags', '+faststart']),
    join(folder, 'preview.mp4')
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg, args, { windowsHide: true, stdio: 'ignore', signal })
    let failure: NodeJS.ErrnoException | null = null
    child.on('error', error => { failure = error })
    child.on('close', code => {
      if (signal.aborted) reject(new AppError('CLIP_CANCELLED'))
      else if (failure?.code === 'ENOENT') reject(missingMediaTools(tools.source))
      else if (failure || code !== 0) reject(new AppError('CLIP_CONVERSION_FAILED'))
      else resolve()
    })
  })
}

async function verifyInputStart(ffprobe: string, file: string, start: number, signal: AbortSignal): Promise<void> {
  const { stdout } = await runFile(ffprobe, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'stream=start_time', '-of', 'csv=p=0', file
  ], { signal, windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 })
  const first = stdout.trim()
  const timestamp = Number(first)
  if (!first || !Number.isFinite(timestamp) || timestamp > start + 0.12) {
    throw new AppError('CLIP_UNAVAILABLE')
  }
}

async function verifyClipVideo(ffprobe: string, file: string, duration: number, hasAudio: boolean, signal: AbortSignal): Promise<void> {
  const { stdout } = await runFile(ffprobe, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'stream=codec_type,codec_name,duration', '-of', 'json', file
  ], { signal, windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024 })
  const data = JSON.parse(stdout) as {
    streams?: { codec_type: string; codec_name: string; duration?: string }[]
  }
  const tracks = data.streams ?? []
  const drift = Math.min(0.35, Math.max(0.12, duration * 0.03))
  const complete = (codec: string, type: string) => tracks.some(track => {
    const seconds = Number(track.duration)
    return track.codec_name === codec && track.codec_type === type &&
      Number.isFinite(seconds) && seconds > 0 && Math.abs(seconds - duration) <= drift
  })
  if (!complete('h264', 'video') || (hasAudio && !complete('aac', 'audio'))) {
    throw new AppError('CLIP_CONVERSION_FAILED')
  }
}

export async function discardClipMp4(folder: string): Promise<void> {
  for (const name of TEMP_FILES) {
    await unlink(join(folder, name)).catch(() => undefined)
  }
  await rmdir(folder).catch(() => undefined)
}

export async function createClipMp4(
  clip: SteamClip,
  cacheRoot: string,
  signal: AbortSignal,
  tools: MediaTools,
  range?: SteamMediaRange,
  compatiblePreview = false
): Promise<{ folder: string; file: string }> {
  const session = await readClipSession(clip).catch(() => { throw new AppError('CLIP_UNAVAILABLE') })
  await verifyMediaTools(tools, signal)
  return createMp4(session, selectClipTracks(session, range), cacheRoot, signal, tools, compatiblePreview ? 'preview' : 'export')
}

export async function createCompatibleClipFragment(
  session: ClipSession,
  cacheRoot: string,
  signal: AbortSignal,
  tools: MediaTools,
  start: number,
  end: number
): Promise<Uint8Array<ArrayBuffer>> {
  const output = await createMp4(session, selectClipWindow(session, start, end), cacheRoot, signal, tools, 'fragment')
  try {
    return Uint8Array.from(await readFile(output.file, { signal }))
  } finally {
    await discardClipMp4(output.folder)
  }
}

async function createMp4(
  session: ClipSession,
  { start, duration, tracks }: ReturnType<typeof selectClipTracks>,
  cacheRoot: string,
  signal: AbortSignal,
  tools: MediaTools,
  format: ClipMp4Format
): Promise<{ folder: string; file: string }> {
  signal.throwIfAborted()
  await mkdir(cacheRoot, { recursive: true })
  const folder = await mkdtemp(join(cacheRoot, 'preview-'))
  try {
    for (const [index, files] of tracks.entries()) {
      await pipeline(
        Readable.from(readTrack(session.directory, files, signal)),
        createWriteStream(join(folder, TEMP_FILES[index]), { flags: 'wx' }),
        { signal }
      )
    }
    const trackFiles = TEMP_FILES.slice(0, tracks.length)
    await Promise.all(trackFiles.map(name => verifyInputStart(tools.ffprobe, join(folder, name), start, signal)))
    const hasAudio = tracks.length > 1
    await convert(tools, folder, start, duration, hasAudio, signal, format)
    const file = join(folder, 'preview.mp4')
    if ((await stat(file)).size === 0) throw new AppError('CLIP_CONVERSION_FAILED')
    if (format !== 'fragment') await verifyClipVideo(tools.ffprobe, file, duration, hasAudio, signal)
    for (const track of trackFiles) {
      await unlink(join(folder, track))
    }
    return { folder, file }
  } catch (error) {
    await discardClipMp4(folder)
    if (signal.aborted) throw new AppError('CLIP_CANCELLED')
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOSPC') throw new AppError('LIB_DISK_FULL')
    throw error instanceof AppError ? error : new AppError('CLIP_CONVERSION_FAILED')
  }
}
