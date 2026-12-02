import { execFile, spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { missingMediaTools, verifyMediaTools, type MediaTools } from '@core/media/ffmpeg-tools'
import { AppError } from '@shared/errors'
import type { SteamMediaRange } from '@shared/steam-clip'
import { clipFragmentPath, readClipSession, selectClipTracks, selectClipWindow, type ClipSession, type SteamClip } from './clips'

const TEMP_FILES = ['video.fmp4', 'audio.fmp4', 'preview.mp4'] as const
type ClipMp4Format = 'export' | 'preview' | 'fragment'
interface ClipConvertOptions {
  verify?: boolean
  d3d11va?: boolean
  exportProgress?: ClipExportProgress
}
interface ClipExportProgress {
  onProgress: (progress: number) => void
  onVerifying: () => void
}

interface ClipMp4Options {
  range?: SteamMediaRange
  compatiblePreview?: boolean
  exportProgress?: ClipExportProgress
}

interface ClipInput {
  url: string
  protocols: 'file' | 'file,concat'
}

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

/** FFmpeg 将 out_time_us（旧版 out_time_ms）均写为微秒。 */
export function readFfmpegProgress(duration: number, onProgress: (progress: number) => void): (chunk: string) => void {
  let partial = ''
  let skipLine = false
  let lastProgress = -1
  return (chunk) => {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start)
      const end = newline < 0 ? chunk.length : newline
      // 只需短的时间字段。忽略异常长的一整行，不累积其内容。
      if (!skipLine && partial.length + end - start <= 128) {
        partial += chunk.slice(start, end)
      } else {
        skipLine = true
      }
      if (newline < 0) break
      const outputTime = skipLine ? undefined : /^out_time_(?:us|ms)=(-?\d{1,15})\r?$/.exec(partial)?.[1]
      if (outputTime !== undefined) {
        const progress = Math.min(1, Math.max(0, Number(outputTime) / (duration * 1_000_000)))
        if (progress > lastProgress) {
          lastProgress = progress
          onProgress(progress)
        }
      }
      partial = ''
      skipLine = false
      start = end + 1
    }
  }
}

async function convert(
  tools: MediaTools,
  folder: string,
  inputs: ClipInput[],
  start: number,
  duration: number,
  signal: AbortSignal,
  format: ClipMp4Format,
  d3d11va = false,
  onProgress?: ClipExportProgress['onProgress']
): Promise<void> {
  const compatiblePreview = format !== 'export'
  const hasAudio = inputs.length > 1
  const inputArgs = inputs.flatMap(({ url, protocols }, index) => [
    ...(index === 0 && d3d11va ? ['-hwaccel', 'd3d11va'] : []),
    '-protocol_whitelist', protocols, '-f', 'mov', '-seek_timestamp', '1', '-ss', start.toFixed(6), '-i', url
  ])
  const scale = compatiblePreview
    ? "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror',
    ...(onProgress ? ['-nostats', '-progress', 'pipe:1'] : []),
    ...(d3d11va ? ['-filter_threads', '2'] : []),
    ...inputArgs,
    '-map', '0:v:0', ...(hasAudio ? ['-map', '1:a:0', '-c:a', 'aac', '-shortest'] : []),
    '-t', duration.toFixed(6), '-c:v', 'libx264', '-preset', compatiblePreview ? 'ultrafast' : 'veryfast',
    '-crf', compatiblePreview ? '23' : '20', '-vf', d3d11va ? `fps=30,${scale}:flags=fast_bilinear` : scale, '-pix_fmt', 'yuv420p',
    ...(format === 'fragment' ? [
      '-r', '30', '-profile:v', 'baseline', '-level:v', '3.1',
      '-maxrate', '8M', '-bufsize', '14M',
      '-movflags', '+empty_moov+frag_keyframe+default_base_moof'
    ] : ['-movflags', '+faststart']),
    join(folder, 'preview.mp4')
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(tools.ffmpeg, args, {
      windowsHide: true,
      stdio: ['ignore', onProgress ? 'pipe' : 'ignore', 'ignore'],
      signal,
      killSignal: onProgress ? 'SIGKILL' : 'SIGTERM'
    })
    let failure: NodeJS.ErrnoException | null = null
    child.on('error', error => { failure = error })
    if (onProgress && child.stdout) {
      child.stdout.setEncoding('utf8').on('data', readFfmpegProgress(duration, onProgress))
      child.stdout.on('error', error => { failure = error })
    }
    child.on('close', code => {
      if (signal.aborted) reject(new AppError('CLIP_CANCELLED'))
      else if (failure?.code === 'ENOENT') reject(missingMediaTools(tools.source))
      else if (failure || code !== 0) reject(new AppError('CLIP_CONVERSION_FAILED'))
      else resolve()
    })
  })
}

function runProbe(
  ffprobe: string, args: string[], signal: AbortSignal, maxBuffer: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let failure: Error | null = null
    const child = execFile(ffprobe, args, { signal, windowsHide: true, timeout: 15000, maxBuffer }, (error, output) => {
      failure = error
      stdout = output
    })
    // 中止回调可能早于进程关闭。等待退出后再处理临时输入和输出文件。
    child.once('close', () => failure ? reject(failure) : resolve(stdout))
  })
}

async function verifyInputStart(ffprobe: string, input: ClipInput, start: number, signal: AbortSignal): Promise<void> {
  const stdout = await runProbe(ffprobe, [
    '-v', 'error', '-protocol_whitelist', input.protocols, '-f', 'mov',
    '-show_entries', 'stream=start_time', '-of', 'csv=p=0', input.url
  ], signal, 32 * 1024)
  const first = stdout.trim()
  const timestamp = Number(first)
  if (!first || !Number.isFinite(timestamp) || timestamp > start + 0.12) {
    throw new AppError('CLIP_UNAVAILABLE')
  }
}

async function verifyClipVideo(
  ffprobe: string, file: string, duration: number, hasAudio: boolean, signal: AbortSignal, fragment = false
): Promise<void> {
  const stdout = await runProbe(ffprobe, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov',
    '-show_entries', 'stream=codec_type,codec_name,duration', '-of', 'json', file
  ], signal, 64 * 1024)
  const data = JSON.parse(stdout) as {
    streams?: { codec_type: string; codec_name: string; duration?: string }[]
  }
  const tracks = data.streams ?? []
  const drift = fragment ? 0.05 : Math.min(0.35, Math.max(0.12, duration * 0.03))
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
  options: ClipMp4Options = {}
): Promise<{ folder: string; file: string }> {
  const session = await readClipSession(clip).catch(() => { throw new AppError('CLIP_UNAVAILABLE') })
  await verifyMediaTools(tools, signal)
  const selection = selectClipTracks(session, options.range, clip.folder.kind)
  return createMp4(session, selection, cacheRoot, signal, tools, options.compatiblePreview ? 'preview' : 'export', {
    exportProgress: options.exportProgress
  })
}

export async function createCompatibleClipFragment(
  session: ClipSession,
  cacheRoot: string,
  signal: AbortSignal,
  tools: MediaTools,
  start: number,
  end: number,
  d3d11va = false
): Promise<{ bytes: Uint8Array<ArrayBuffer>; d3d11va: boolean }> {
  const selection = selectClipWindow(session, start, end)
  const onBoundary = session.segmentSeconds === 3 && start >= 3 && start % 3 === 0 && end - start <= 3
  const preferred = onBoundary ? selectClipWindow(session, start, end, false) : selection
  const attempt = (chosen: typeof selection, options?: ClipConvertOptions) =>
    createMp4(session, chosen, cacheRoot, signal, tools, 'fragment', options)
  const retryable = (error: unknown): boolean =>
    error instanceof AppError && ['CLIP_UNAVAILABLE', 'CLIP_CONVERSION_FAILED'].includes(error.code)

  let output: Awaited<ReturnType<typeof attempt>> | undefined
  if (d3d11va) {
    try {
      output = await attempt(preferred, { verify: true, d3d11va: true })
    } catch (error) {
      if (!retryable(error)) throw error
      d3d11va = false
    }
  }
  if (!output && onBoundary) {
    try {
      // 先读目标分片，输出时长不足时补读前一片。
      output = await attempt(preferred, { verify: true })
    } catch (error) {
      if (!retryable(error)) throw error
    }
  }
  output ??= await attempt(selection, { verify: onBoundary })
  try {
    return { bytes: Uint8Array.from(await readFile(output.file, { signal })), d3d11va }
  } finally {
    await discardClipMp4(output.folder)
  }
}

async function fragmentInputs(directory: string, tracks: string[][]): Promise<ClipInput[] | null> {
  const paths = await Promise.all(tracks.map(files => Promise.all(files.map(file => clipFragmentPath(directory, file)))))
  if (paths.some(files => files.some(path => path.includes('|')))) return null
  const inputs = paths.map(files => ({
    url: `concat:${files.map(path => `file:${path}`).join('|')}`,
    protocols: 'file,concat' as const
  }))
  // 超长目录仍沿用临时文件，避免超过 Windows 进程参数和 FFmpeg 的 URL 长度限制。
  return inputs.every(input => input.url.length < 2048) ? inputs : null
}

async function createMp4(
  session: ClipSession,
  { start, duration, tracks }: ReturnType<typeof selectClipTracks>,
  cacheRoot: string,
  signal: AbortSignal,
  tools: MediaTools,
  format: ClipMp4Format,
  options?: ClipConvertOptions
): Promise<{ folder: string; file: string }> {
  signal.throwIfAborted()
  await mkdir(cacheRoot, { recursive: true })
  const folder = await mkdtemp(join(cacheRoot, 'preview-'))
  try {
    const directInputs = format === 'fragment' && tools.source === 'bundled'
      ? await fragmentInputs(session.directory, tracks)
      : null
    const tempInputs: ClipInput[] = []
    if (!directInputs) {
      for (const [index, files] of tracks.entries()) {
        const url = join(folder, TEMP_FILES[index])
        await pipeline(
          Readable.from(readTrack(session.directory, files, signal)),
          createWriteStream(url, { flags: 'wx' }),
          { signal }
        )
        tempInputs.push({ url, protocols: 'file' })
      }
    }
    const inputs = directInputs ?? tempInputs
    const checks = await Promise.allSettled(inputs.map(input => verifyInputStart(tools.ffprobe, input, start, signal)))
    const failed = checks.find(check => check.status === 'rejected')
    if (failed) throw failed.reason
    await convert(tools, folder, inputs, start, duration, signal, format, options?.d3d11va, options?.exportProgress?.onProgress)
    options?.exportProgress?.onVerifying()
    const file = join(folder, 'preview.mp4')
    if ((await stat(file)).size === 0) throw new AppError('CLIP_CONVERSION_FAILED')
    if (format !== 'fragment' || options?.verify) {
      await verifyClipVideo(tools.ffprobe, file, duration, inputs.length > 1, signal, format === 'fragment')
    }
    for (const input of tempInputs) await unlink(input.url)
    return { folder, file }
  } catch (error) {
    await discardClipMp4(folder)
    if (signal.aborted) throw new AppError('CLIP_CANCELLED')
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOSPC') throw new AppError('LIB_DISK_FULL')
    throw error instanceof AppError ? error : new AppError('CLIP_CONVERSION_FAILED')
  }
}
