import { describe, expect, it } from 'vitest'
import { positionTimeline, timelineTicks, zoomTimeline } from '../../src/renderer/src/clip-timeline'

describe('裁剪时间轴视窗', () => {
  const duration = 3_900_000

  it('缩放时保持鼠标所指的绝对时间和屏幕位置', () => {
    const view = { start: 3_580_000, span: 40_000 }
    expect(zoomTimeline(view, duration, 0.5, 3_610_000, 0.75)).toEqual({ start: 3_595_000, span: 20_000 })
    expect(zoomTimeline({ start: 3_595_000, span: 20_000 }, duration, 2, 3_610_000, 0.75)).toEqual(view)
  })

  it('把平移和缩放限制在录像边界，短剪辑保持全览', () => {
    expect(positionTimeline(-400, 4000, duration)).toEqual({ start: 0, span: 4000 })
    expect(positionTimeline(duration, 4000, duration)).toEqual({ start: duration - 4000, span: 4000 })
    expect(positionTimeline(duration, 400, duration)).toEqual({ start: duration - 1000, span: 1000 })
    expect(positionTimeline(300, 200, 700)).toEqual({ start: 0, span: 700 })
    expect(zoomTimeline({ start: 3000, span: 2000 }, duration, duration, 4000, 0.5))
      .toEqual({ start: 0, span: duration })
  })

  it('跨过一小时时仍按源时间显示刻度，放大后有小数秒刻度', () => {
    expect(timelineTicks({ start: 3_598_900, span: 4200 })).toEqual([
      3_599_000, 3_600_000, 3_601_000, 3_602_000, 3_603_000
    ])
    expect(timelineTicks({ start: 3010, span: 1000 })).toEqual([3200, 3400, 3600, 3800, 4000])
  })
})
