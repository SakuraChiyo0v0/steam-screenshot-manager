import { describe, expect, it } from 'vitest'
import { describeSyncResult } from '../../src/renderer/src/syncResult'

const result = { sources: 1, targets: 1, backedUp: 6, failed: 0, pulled: 2, writtenBack: -1, cancelled: false, steps: [] }
const write = { step: 'writeback' as const, count: 0, ok: true, detail: '请完全退出 Steam 后重新同步。' }

describe('同步摘要', () => {
  it('未写回时直接说明原因，保留其他步骤', () => {
    const push = { ...write, step: 'push' as const, detail: '已备份' }
    const view = describeSyncResult({ ...result, steps: [push, write] })
    expect(view.summary).toContain(write.detail)
    expect(view.retry).toBe(true)
    expect(view.steps).toEqual([push])
  })
  it('失败与跳过分开显示', () => {
    expect(describeSyncResult({ ...result, steps: [{ ...write, ok: false }] }).summary).toContain('写回 Steam 失败')
  })
  it('中途停止不提示写回失败或重试', () => {
    const view = describeSyncResult({ ...result, cancelled: true })
    expect(view.summary).toContain('已停止')
    expect(view.summary).not.toContain('写回')
    expect(view.retry).toBe(false)
  })
  it.each([0, 2])('完成写回 %i 张', (writtenBack) => {
    const view = describeSyncResult({ ...result, writtenBack })
    expect(view.summary).toContain(`写回 Steam ${writtenBack} 张`)
    expect(view.retry).toBe(false)
  })
  it('写回成功但推送失败时仍可重试', () => {
    expect(describeSyncResult({ ...result, writtenBack: 2, failed: 1 }).retry).toBe(true)
  })
})
