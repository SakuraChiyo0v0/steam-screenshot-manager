import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '@shared/errors'

export interface MediaTools {
  readonly source: 'bundled' | 'system'
  readonly ffmpeg: string
  readonly ffprobe: string
}

const runFile = promisify(execFile)

function isExecutableFile(path: string): boolean {
  try {
    const info = lstatSync(path)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

export function resolveMediaTools(bundledDir: string, packaged: boolean): MediaTools {
  const ffmpeg = join(bundledDir, 'ffmpeg.exe')
  const ffprobe = join(bundledDir, 'ffprobe.exe')
  if (isExecutableFile(ffmpeg) && isExecutableFile(ffprobe)) return { source: 'bundled', ffmpeg, ffprobe }
  if (packaged) throw missingMediaTools('bundled')
  return { source: 'system', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }
}

export function missingMediaTools(source: MediaTools['source']): AppError {
  return new AppError(source === 'bundled' ? 'CLIP_FFMPEG_BUNDLED_MISSING' : 'CLIP_FFMPEG_MISSING')
}

export async function supportsD3d11va(tools: MediaTools, signal?: AbortSignal): Promise<boolean> {
  if (process.platform !== 'win32') return false
  try {
    const { stdout } = await runFile(tools.ffmpeg, ['-hide_banner', '-hwaccels'], {
      signal, windowsHide: true, timeout: 6000, maxBuffer: 64 * 1024
    })
    return /^d3d11va\s*$/m.test(stdout)
  } catch {
    return false
  }
}

export async function verifyMediaTools(tools: MediaTools, signal?: AbortSignal): Promise<{
  source: MediaTools['source']
  version: string
}> {
  const options = { signal, windowsHide: true, timeout: 6000, maxBuffer: 256 * 1024 }
  try {
    const [{ stdout }, { stdout: probe }] = await Promise.all([
      runFile(tools.ffmpeg, ['-hide_banner', '-encoders'], options),
      runFile(tools.ffprobe, ['-version'], options)
    ])
    if (!/^\s*V\S*\s+libx264\s/m.test(stdout)) {
      throw tools.source === 'bundled' ? missingMediaTools('bundled') : new AppError('CLIP_FFMPEG_ENCODER_MISSING')
    }
    return { source: tools.source, version: probe.split(/\r?\n/, 1)[0] }
  } catch (error) {
    if (signal?.aborted) throw new AppError('CLIP_CANCELLED')
    if (error instanceof AppError) throw error
    if (tools.source === 'bundled' || (error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      throw missingMediaTools(tools.source)
    }
    throw new AppError('CLIP_CONVERSION_FAILED')
  }
}
