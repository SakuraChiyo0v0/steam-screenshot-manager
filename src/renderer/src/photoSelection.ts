import { describeError } from '@shared/messages'
import type { ExportDirStateDto, ExportStartPayload } from '@shared/ipc'
import type { ExportSummaryDto } from '@shared/types'
import type { ViewerItem } from './view-model'

export type Basket = ReadonlyMap<string, ViewerItem>

// 在切换相册、搜索或分页时保留顺序和预览信息。只记录可在本机导出的截图。
export function addPhotos(basket: Basket, photos: readonly ViewerItem[]): Basket {
  const next = new Map(basket)
  for (const photo of photos) {
    if (photo.available) next.set(photo.id, photo)
  }
  return next
}

export function removePhoto(basket: Basket, id: string): Basket {
  const next = new Map(basket)
  next.delete(id)
  return next
}

export async function exportPhotos(
  ids: string[],
  pickDirectory: () => Promise<ExportDirStateDto>,
  start: (input: ExportStartPayload) => Promise<Pick<ExportSummaryDto, 'total' | 'written' | 'failed' | 'skipped' | 'cancelled'>>
): Promise<string> {
  // 主进程将空列表解释为不限制范围。空选区绝不能触发整库导出。
  if (!ids.length) return ''
  try {
    const { targetDir } = await pickDirectory()
    if (!targetDir) return ''
    const result = await start({ targetDir, layout: 'game-year', assetIds: ids })
    const missing = ids.length - result.total
    return `已导出 ${result.written} 张 · 已存在 ${result.skipped} 张 · 失败 ${result.failed} 张` +
      (missing > 0 ? ` · 未找到 ${missing} 张` : '') + (result.cancelled ? ' · 已停止' : '')
  } catch (error) {
    return describeError(error instanceof Error ? error.message : String(error))
  }
}
