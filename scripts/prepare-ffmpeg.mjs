import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const outputDir = resolve(dirname(scriptPath), '../build/ffmpeg')
const files = ['ffmpeg.exe', 'ffprobe.exe', 'LICENSE-FFmpeg.txt', 'LICENSE-x264.txt']

export async function prepareFfmpeg() {
  const manifest = await readFile(join(outputDir, 'SHA256SUMS'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    throw new Error('缺少内置 FFmpeg 构建产物。请按 README 的打包说明准备 build/ffmpeg。')
  })

  for (const name of files) {
    const expected = manifest.split(/\r?\n/).find(line => line.slice(66) === name)?.slice(0, 64)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(outputDir, name))) hash.update(chunk)
    if (hash.digest('hex') !== expected) throw new Error(`内置 FFmpeg 文件校验失败（${name}）`)
  }
}

export default async function beforePack(context) {
  if (context.electronPlatformName === 'win32') await prepareFfmpeg()
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  prepareFfmpeg().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
