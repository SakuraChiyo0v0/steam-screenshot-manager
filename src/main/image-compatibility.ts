import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { generatePreviews, type PreviewSize } from '@core/library/previews'
import { appMediaTools } from './media-tools'

const runFile = promisify(execFile)
const pending = new Map<string, Promise<string>>()
let conversions = Promise.resolve()

/** TGA 派生图只写进可丢弃缓存，导出与备份继续读取原始字节。 */
export async function compatibleImagePath(sourcePath: string, cacheRoot: string, sha256: string): Promise<string> {
  if (extname(sourcePath).toLowerCase() !== '.tga') return sourcePath
  const target = join(cacheRoot, 'display', `${sha256}.jpg`)
  if (existsSync(target)) return target
  const current = pending.get(target)
  if (current) return current

  const job = conversions.then(async () => {
    const temporary = `${target}.${randomUUID()}.jpg`
    try {
      await mkdir(dirname(target), { recursive: true })
      await runFile(appMediaTools().ffmpeg, [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'image2', '-pattern_type', 'none', '-c:v', 'targa',
        '-i', sourcePath, '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '2', '-update', '1', temporary
      ], { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 })
      await rename(temporary, target)
      return target
    } finally {
      pending.delete(target)
      await rm(temporary, { force: true }).catch(() => {})
    }
  })
  pending.set(target, job)
  conversions = job.then(() => {}, () => {})
  return job
}

export async function generateAssetPreviews(input: Parameters<typeof generatePreviews>[0]) {
  const sourcePath = await compatibleImagePath(input.sourcePath, input.cacheRoot, input.sha256)
  return generatePreviews({ ...input, sourcePath })
}

export async function generateAssetPreview(input: Omit<Parameters<typeof generatePreviews>[0], 'sizes'> & { size: PreviewSize }) {
  return (await generateAssetPreviews({ ...input, sizes: [input.size] }))[0] ?? null
}
