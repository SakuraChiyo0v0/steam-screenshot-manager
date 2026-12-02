import { describe, expect, it } from 'vitest'
import { readFfmpegProgress } from '@core/steam/clip-video'

describe('Steam 视频转换进度', () => {
  it('根据输出微秒和选段时长计算比例，处理分块和旧版 FFmpeg 字段', () => {
    const values: number[] = []
    const read = readFfmpegProgress(4, progress => values.push(progress))
    read('frame=0\nout_time_us=-1000\nprogress=continue\nout_time_')
    read('us=1000000\r')
    read('\nout_time_ms=1000000\nout_time_us=999000\n')
    read('out_time_ms=2000000\nout_time_us=4500000\nprogress=end\n')

    expect(values).toEqual([0, 0.25, 0.5, 1])
  })

  it('跳过过长和无效行，下一条正常进度仍可读取', () => {
    const values: number[] = []
    const read = readFfmpegProgress(2, progress => values.push(progress))
    read('out_time_us=' + '0'.repeat(8192))
    read('800000\nout_time_us=N/A\nout_time_us=NaN\n')
    read('out_time_us=1000000\n')

    expect(values).toEqual([0.5])
  })
})
