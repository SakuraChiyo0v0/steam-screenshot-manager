import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveMediaTools, verifyMediaTools } from '@core/media/ffmpeg-tools'

let bundle: string

beforeEach(async () => {
  bundle = await mkdtemp(join(await realpath(tmpdir()), 'ssm-ffmpeg-tools-'))
})

afterEach(async () => {
  await rm(bundle, { recursive: true, force: true })
})

describe('媒体工具定位', () => {
  it('使用随包工具的绝对路径', async () => {
    const ffmpeg = join(bundle, 'ffmpeg.exe')
    const ffprobe = join(bundle, 'ffprobe.exe')
    await Promise.all([writeFile(ffmpeg, 'exe'), writeFile(ffprobe, 'exe')])
    expect(resolveMediaTools(bundle, true)).toEqual({ source: 'bundled', ffmpeg, ffprobe })
    expect(resolveMediaTools(bundle, false)).toEqual({ source: 'bundled', ffmpeg, ffprobe })
  })

  it('随包文件不全时，生产版提示修复安装，开发环境可使用系统组件', async () => {
    await writeFile(join(bundle, 'ffmpeg.exe'), 'exe')
    expect(() => resolveMediaTools(bundle, true)).toThrow(expect.objectContaining({ code: 'CLIP_FFMPEG_BUNDLED_MISSING' }))
    expect(resolveMediaTools(bundle, false)).toEqual({ source: 'system', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' })
  })

  it('随包程序在启动时不可用，会返回修复安装错误', async () => {
    await expect(verifyMediaTools({
      source: 'bundled', ffmpeg: join(bundle, 'ffmpeg.exe'), ffprobe: join(bundle, 'ffprobe.exe')
    })).rejects.toMatchObject({ code: 'CLIP_FFMPEG_BUNDLED_MISSING' })
  })
})
