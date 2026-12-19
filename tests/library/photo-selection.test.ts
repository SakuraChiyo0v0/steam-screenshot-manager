import { describe, expect, it, vi } from 'vitest'
import { addPhotos, exportPhotos, removePhoto } from '../../src/renderer/src/photoSelection'
import type { ViewerItem } from '../../src/renderer/src/view-model'

function shot(id: string, gameName: string, available = true): ViewerItem {
  return { id, gameName, available, title: '同名截图.jpg', filename: '同名截图.jpg',
    src: '', thumbSrc: '', miniSrc: '', date: '', dateSource: '', width: null, height: null,
    archived: false, backedUp: false, bytes: 42, bytesLabel: '42 B' }
}


describe('临时选片篮', () => {
  it('跨相册保留同名截图，过滤不可用项，重复加入按 ID 去重且不改变顺序', () => {
    const first = addPhotos(new Map(), [shot('a', 'A'), shot('gone', 'A', false)])
    const second = addPhotos(first, [shot('b', 'B'), shot('a', 'A')])
    expect([...second.keys()]).toEqual(['a', 'b'])
    expect([...first.keys()]).toEqual(['a'])
    expect([...removePhoto(second, 'a').keys()]).toEqual(['b'])
    expect(second.size).toBe(2)
  })

  it('空篮不会触发整库导出，取消目录选择不会写入', async () => {
    const pickExportDir = vi.fn(async () => ({ targetDir: null }))
    const startExport = vi.fn()
    expect(await exportPhotos([], pickExportDir, startExport)).toBe('')
    expect(pickExportDir).not.toHaveBeenCalled()
    expect(await exportPhotos(['a'], pickExportDir, startExport)).toBe('')
    expect(startExport).not.toHaveBeenCalled()
  })

  it('只导出篮中 ID，报告期间缺失的截图', async () => {
    const startExport = vi.fn(async () => ({
      total: 1, written: 1, skipped: 0, failed: 0, cancelled: false
    }))
    expect(await exportPhotos(['a', 'b'], async () => ({ targetDir: 'D:/选片' }), startExport)).toContain('未找到 1 张')
    expect(startExport).toHaveBeenCalledWith({ targetDir: 'D:/选片', layout: 'game-year', assetIds: ['a', 'b'] })
  })
})
