import { mkdtemp, mkdir, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clipFragmentStream, readClipSession, scanClipFolders, selectClipTracks, selectClipWindow, steamClipsDirectory } from '@core/steam/clips'
import { formatMediaTime, mediaRange, parseMediaTime } from '@shared/steam-clip'

const MPD = '<MPD type="static" mediaPresentationDuration="PT1M2.5S"><Period start="PT28M10.517S"><AdaptationSet contentType="audio"></AdaptationSet></Period></MPD>'
const BACKGROUND_TEMPLATE = '<SegmentTemplate duration="3000000" timescale="1000000" startNumber="243"/>'

let root: string
let folder: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ssm-clip-test-'))
  folder = join(root, 'userdata', '77', 'gamerecordings', 'clips')
  await mkdir(folder, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function makeSession(clip: string, name: string, files: string[] = []) {
  const session = join(folder, clip, 'video', name)
  await mkdir(session, { recursive: true })
  await writeFile(join(session, 'session.mpd'), MPD)
  await Promise.all(files.map(file => writeFile(join(session, file), 'fixture')))
  return session
}

function scan() {
  return scanClipFolders([{ path: folder, kind: 'clip', accountId: '77', accountName: '测试账号' }])
}

describe('Steam 剪辑目录', () => {
  it('从没有截图的账号发现剪辑，并按会话文件顺序读取', async () => {
    const directory = await steamClipsDirectory(root, 'userdata', '77', 'gamerecordings', 'clips')
    expect(directory).toBe(await realpath(folder))
    const clipName = 'clip_438100_20261130_093000'
    await makeSession(clipName, 'bg_438100_20261130_092900', [
      'chunk-stream0-00006.m4s', 'init-stream0.m4s', 'chunk-stream0-00005.m4s',
      'chunk-stream1-00005.m4s', 'init-stream1.m4s'
    ])
    await writeFile(join(folder, clipName, 'thumbnail.jpg'), 'cover')
    const { clips } = await scan()
    expect(clips).toHaveLength(1)
    expect(clips[0]).toMatchObject({
      gameId: '438100', capturedAt: '2026-11-30T09:30:00.000Z',
      durationSeconds: 62.5, sourceStartSeconds: 1690.517, hasCover: true, state: 'ready'
    })
    expect((await readClipSession(clips[0])).tracks[0]).toEqual([
      'init-stream0.m4s', 'chunk-stream0-00005.m4s', 'chunk-stream0-00006.m4s'
    ])
    expect(selectClipTracks(await readClipSession(clips[0]))).toMatchObject({ start: 1690.517, duration: 62.5 })
  })

  it('在已保存剪辑的时间零点上二次裁剪，无需固定分片长度', async () => {
    await makeSession('clip_438100_20261130_093000', 'bg_438100_20261130_092900', [
      'init-stream0.m4s', 'chunk-stream0-00005.m4s', 'chunk-stream0-00006.m4s',
      'init-stream1.m4s', 'chunk-stream1-00005.m4s'
    ])
    const { clips } = await scan()
    const session = await readClipSession(clips[0])
    expect(session.segmentSeconds).toBeNull()
    expect(selectClipTracks(session, { startSeconds: 1.25, endSeconds: 3.5 }, 'clip')).toEqual({
      start: 1691.767, duration: 2.25, tracks: session.tracks
    })
    expect(() => selectClipTracks(session, { startSeconds: 62, endSeconds: 63 }, 'clip'))
      .toThrow(expect.objectContaining({ code: 'CLIP_RANGE_INVALID' }))
  })

  it('独立标记不连续的片段和多会话剪辑，忽略非法日期', async () => {
    await makeSession('clip_1_20261130_090000', 'fg_1_20261130_085900', [
      'init-stream0.m4s', 'chunk-stream0-00001.m4s', 'chunk-stream0-00003.m4s'
    ])
    await makeSession('clip_2_20261130_080000', 'bg_2_20261130_075900')
    await makeSession('clip_2_20261130_080000', 'bg_2_20261130_075901')
    await makeSession('clip_3_20261131_080000', 'bg_3_20261130_075901')
    const { clips, unreadableFolders } = await scan()
    expect(unreadableFolders).toBe(0)
    expect(clips.map(clip => [clip.gameId, clip.state])).toEqual([
      ['1', 'incomplete'], ['2', 'unsupported']
    ])
  })

  it('先规范化用户选择的根路径别名，并继续拒绝越界的子目录链接', async () => {
    const alias = join(root, 'source-alias')
    const outside = join(root, 'outside')
    const outbound = join(folder, 'outbound')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await mkdir(outside)
    await symlink(folder, alias, linkType)
    await symlink(outside, outbound, linkType)
    try {
      const clipName = 'clip_438100_20261201_001500'
      await makeSession(clipName, 'fg_438100_20261201_001400', [
        'init-stream0.m4s', 'chunk-stream0-00001.m4s',
        'init-stream1.m4s', 'chunk-stream1-00001.m4s'
      ])
      expect(await steamClipsDirectory(alias, clipName)).toBe(await realpath(join(folder, clipName)))
      expect(await steamClipsDirectory(alias, 'outbound')).toBeNull()
      const { clips } = await scanClipFolders([{ path: alias, kind: 'clip', accountId: null, accountName: '自选' }])
      expect(clips).toHaveLength(1)
      expect(clips[0].folder.path).toBe(await realpath(folder))
    } finally {
      await unlink(outbound)
      await unlink(alias)
    }
  })

  it('重新检查来源，已移走的剪辑不可生成视频', async () => {
    const clipName = 'clip_438100_20261130_093000'
    await makeSession(clipName, 'fg_438100_20261130_092900')
    const { clips } = await scan()
    await rm(join(folder, clipName), { recursive: true })
    await expect(readClipSession(clips[0])).rejects.toMatchObject({ code: 'CLIP_UNAVAILABLE' })
  })
})

describe('Steam 后台录像的保留区间', () => {
  async function backgroundFixture(type: string, numbers: number[], start = 'PT12M6S') {
    const video = join(root, 'userdata', '77', 'gamerecordings', 'video')
    const session = join(video, 'bg_250820_20261201_001500_0')
    await mkdir(session, { recursive: true })
    const manifest = `<MPD type="${type}" mediaPresentationDuration="PT12S"><Period start="${start}">
      <AdaptationSet contentType="video"><Representation id="0" mimeType="video/mp4" codecs="hev1.2.4.L123.B0">${BACKGROUND_TEMPLATE}</Representation></AdaptationSet>
      <AdaptationSet contentType="audio"><Representation id="1" mimeType="audio/mp4" codecs="mp4a.40.2">${BACKGROUND_TEMPLATE}</Representation></AdaptationSet></Period></MPD>`
    await writeFile(join(session, 'session.mpd'), manifest)
    for (const track of [0, 1]) {
      await writeFile(join(session, `init-stream${track}.m4s`), 'init')
      for (const number of numbers) {
        await writeFile(join(session, `chunk-stream${track}-${String(number).padStart(5, '0')}.m4s`), 'media')
      }
    }
    return scanClipFolders([{ path: video, kind: 'background', accountId: '77', accountName: '测试账号' }])
  }

  it('以首个保留分片为索引零点，并以同一流时间轴对齐两条轨道', async () => {
    const { clips } = await backgroundFixture('static', [243, 244, 245, 246])
    expect(clips[0]).toMatchObject({ gameId: '250820', sourceStartSeconds: 726, durationSeconds: 12, state: 'ready' })
    const session = await readClipSession(clips[0])
    const result = selectClipTracks(session, { startSeconds: 7, endSeconds: 9 })
    expect(result).toMatchObject({ start: 733, duration: 2 })
    expect(result.tracks[0]).toEqual([
      'init-stream0.m4s', 'chunk-stream0-00244.m4s', 'chunk-stream0-00245.m4s', 'chunk-stream0-00246.m4s'
    ])
    expect(clipFragmentStream(session, result, true)).toEqual({
      start: 733, duration: 2, firstSegmentStart: 729, segmentSeconds: 3, segmentCount: 3,
      mimeTypes: ['video/mp4; codecs="hev1.2.4.L123.B0"', 'audio/mp4; codecs="mp4a.40.2"']
    })
    expect(() => selectClipTracks(session, { startSeconds: 7, endSeconds: 12.1 })).toThrow()
    expect(() => selectClipTracks(session, { startSeconds: 8, endSeconds: 7 })).toThrow()
    const aligned = selectClipWindow(session, 6, 9, false)
    expect(aligned).toEqual({ start: 732, duration: 3, tracks: [
      ['init-stream0.m4s', 'chunk-stream0-00245.m4s', 'chunk-stream0-00246.m4s'],
      ['init-stream1.m4s', 'chunk-stream1-00245.m4s', 'chunk-stream1-00246.m4s']
    ] })
  })

  it('区分正在录制和分片缺失', async () => {
    expect((await backgroundFixture('dynamic', [243])).clips[0].state).toBe('recording')
    expect((await backgroundFixture('static', [243, 245, 246])).clips[0].state).toBe('incomplete')
  })

  it('轮转改变时间零点后，旧的选段必须刷新再读取', async () => {
    const { clips } = await backgroundFixture('static', [243, 244, 245, 246])
    await backgroundFixture('static', [243, 244, 245, 246], 'PT12M9S')
    await expect(readClipSession(clips[0])).rejects.toMatchObject({ code: 'CLIP_UNAVAILABLE' })
  })

  it('长录像仅装配选段附近的分片', () => {
    const raw = Array.from({ length: 1247 }, (_, i) => String(243 + i))
    const result = selectClipTracks({
      directory: 'video', startSeconds: 726, durationSeconds: 3739.872, segmentSeconds: 3,
      tracks: [['init', ...raw]]
    }, { startSeconds: 906, endSeconds: 912 })
    expect(result).toEqual({ start: 1632, duration: 6, tracks: [['init', '544', '545', '546', '547']] })
  })
})

describe('选段时间格式', () => {
  it('识别秒数及分秒/小时时间，不把时间进位错误当成有效输入', () => {
    expect(parseMediaTime('15.375')).toBe(15.375)
    expect(parseMediaTime('2:03.5')).toBe(123.5)
    expect(parseMediaTime('1:02:03.005')).toBe(3723.005)
    expect(parseMediaTime('1:60')).toBeNull()
    expect(parseMediaTime('')).toBeNull()
    expect(formatMediaTime(3723.005, true)).toBe('1:02:03.005')
    expect(formatMediaTime(11.999)).toBe('0:12')
    expect(mediaRange(3700, 3700.1, 3800)).toEqual({ startSeconds: 3700, endSeconds: 3700.1 })
    expect(mediaRange(0, Number.POSITIVE_INFINITY, 30)).toBeNull()
  })
})
