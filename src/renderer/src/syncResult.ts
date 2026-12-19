import type { SyncAllResultDto } from '@shared/types'

export function describeSyncResult(result: SyncAllResultDto) {
  const { backedUp, pulled, writtenBack, cancelled, steps } = result
  const write = steps.find((step) => step.step === 'writeback')
  const retry = !cancelled && (writtenBack < 0 || result.failed > 0 || steps.some((step) => !step.ok))
  const counts = [`已备份 ${backedUp} 张`, `取回 ${pulled} 张`]
  if (cancelled) counts.unshift('同步已停止')
  if (writtenBack >= 0) counts.push(`写回 Steam ${writtenBack} 张`)
  else if (!cancelled) counts.push(write?.ok === false ? '写回 Steam 失败' : '未写回 Steam')

  // 把未写回的原因和下一步放在摘要旁，避免在明细里重复显示。
  const explain = writtenBack < 0 && !cancelled && write?.detail
  return {
    retry,
    summary: counts.join(' · ') + (explain ? `。${explain}` : ''),
    steps: explain ? steps.filter((step) => step !== write) : steps
  }
}
