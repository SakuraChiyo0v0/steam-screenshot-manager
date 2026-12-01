import { execFile, spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { isInsideRoot } from '@core/library/asset-paths'
import { AppError } from '@shared/errors'
import type { SteamMediaRange } from '@shared/steam-clip'
import { readClipSession, selectClipTracks, type SteamClip } from './clips'

const TEMP_FILES = ['video.fmp4', 'audio.fmp4', 'preview.mp4'] as const
const runFile = promisify(execFile)

async function checkFfmpeg(signal: AbortSignal): Promise<void> {
  const options = { signal, windowsHide: true, timeout: 6000, maxBuffer: 256 * 1024 }
  try {
    const [{ stdout }] = await Promise.all([
      runFile('ffmpeg', ['-hide_banner', '-encoders'], options),
      runFile('ffprobe', ['-version'], options)
    ])
    if (!/^\s*V\S*\s+libx264\s/m.test(stdout)) throw new AppError('CLIP_FFMPEG_ENCODER_MISSING')
  } catch (error) {
    if (signal.aborted) throw new AppError('CLIP_CANCELLED')
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') throw new AppError('CLIP_FFMPEG_MISSING')
    throw error instanceof AppError ? error : new AppError('CLIP_CONVERSION_FAILED')
  }
}

async function* readTrack(
  directory: string,
  files: readonly string[],
  signal: AbortSignal
): AsyncGenerator<Buffer> {
  for (const name of files) {
    signal.throwIfAborted()
    const path = join(directory, name)
    const info = await lstat(path)
    if (!isInsideRoot(directory, await realpath(path)) || !info.isFile() || info.size === 0) {
      throw new AppError('CLIP_UNAVAILABLE')
    }
    const stream = createReadStream(path, { signal })
    for await (const chunk of stream) yield chunk as Buffer
  }
}

async function convert(
  folder: string,
  start: number,
  duration: number,
  hasAudio: boolean,
  signal: AbortSignal
): Promise<void> {
  const input = (name: string) => [
    '-protocol_whitelist', 'file', '-f', 'mov',
    '-seek_timestamp', '1', '-ss', start.toFixed(6), '-i', join(folder, name)
  ]
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror',
    ...input('video.fmp4'), ...(hasAudio ? input('audio.fmp4') : []),
    '-map', '0:v:0', ...(hasAudio ? ['-map', '1:a:0', '-c:a', 'aac', '-shortest'] : []),
    '-t', duration.toFixed(6), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', join(folder, 'preview.mp4')
  ]
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { windowsHide: true, stdio: 'ignore', signal })
    let failure: NodeJS.ErrnoException | null = null
    child.on('error', error => { failure = error })
    child.on('close', code => {
      if (signal.aborted) reject(new AppError('CLIP_CANCELLED'))
      else if (failure?.code === 'ENOENT') reject(new AppError('CLIP_FFMPEG_MISSING'))
      else if (failure || code !== 0) reject(new AppError('CLIP_CONVERSION_FAILED'))
      else resolve()
    })
  })
}

async function verifyInputStart(file: string, start: number, signal: AbortSignal): Promise<void> {
  const { stdout } = await runFile('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'stream=start_time', '-of', 'csv=p=0', file
  ], { signal, windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 })
  const first = stdout.trim()
  const timestamp = Number(first)
  if (!first || !Number.isFinite(timestamp) || timestamp > start + 0.12) {
    throw new AppError('CLIP_UNAVAILABLE')
  }
}

async function verifyClipVideo(file: string, duration: number, hasAudio: boolean, signal: AbortSignal): Promise<void> {
  const { stdout } = await runFile('ffprobe', [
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

export async function discardClipPreview(folder: string): Promise<void> {
  for (const name of TEMP_FILES) {
    await unlink(join(folder, name)).catch(() => undefined)
  }
  await rmdir(folder).catch(() => undefined)
}

export async function createClipPreview(
  clip: SteamClip,
  cacheRoot: string,
  signal: AbortSignal,
  range?: SteamMediaRange
): Promise<{ folder: string; file: string }> {
  const session = await readClipSession(clip).catch(() => { throw new AppError('CLIP_UNAVAILABLE') })
  const { start, duration, tracks } = selectClipTracks(session, range)
  signal.throwIfAborted()
  await checkFfmpeg(signal)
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
    await Promise.all(trackFiles.map(name => verifyInputStart(join(folder, name), start, signal)))
    const hasAudio = tracks.length > 1
    await convert(folder, start, duration, hasAudio, signal)
    const file = join(folder, 'preview.mp4')
    if ((await stat(file)).size === 0) throw new AppError('CLIP_CONVERSION_FAILED')
    await verifyClipVideo(file, duration, hasAudio, signal)
    for (const track of trackFiles) {
      await unlink(join(folder, track))
    }
    return { folder, file }
  } catch (error) {
    await discardClipPreview(folder)
    if (signal.aborted) throw new AppError('CLIP_CANCELLED')
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOSPC') throw new AppError('LIB_DISK_FULL')
    throw error instanceof AppError ? error : new AppError('CLIP_CONVERSION_FAILED')
  }
}
