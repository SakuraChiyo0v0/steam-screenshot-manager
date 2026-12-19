import { useCallback, useEffect, useState } from 'react'
import { ArrowClockwiseIcon, CheckCircleIcon, CloudArrowUpIcon, GameControllerIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { describeError } from '@shared/messages'
import type { RemoteTargetDto, SyncAllResultDto, SyncSummaryDto } from '@shared/types'
import { call, getApi } from './api'
import { describeSyncResult } from './syncResult'
import { RemoteToLibrary } from './RemoteToLibrary'
import { JobCenter } from './JobCenter'
import { SettingsCard, SettingsGroup } from './SettingsUI'

/**
 * 同步中心。
 *
 * 只回答两个问题：
 *   1. 我 Steam 里的截图，备份出去了吗？
 *   2. 这台新机器上，怎么把备份里的图搬回 Steam？
 *
 * 中间那些「归档 / 图库 / 账本」的概念都藏起来：同步就是"取并集"——
 * 有新截图就推到所有备份地址，本机删了东西也不会去删备份。
 */
export function SyncCenter() {
  const [summary, setSummary] = useState<SyncSummaryDto | null>(null)
  const [targets, setTargets] = useState<RemoteTargetDto[]>([])
  const [running, setRunning] = useState(false)
  const [syncRunning, setSyncRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [note, setNote] = useState('')
  const [last, setLast] = useState<SyncAllResultDto | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!getApi()) return
    const [nextSummary, nextTargets] = await Promise.all([
      call((api) => api.getSyncSummary()),
      call((api) => api.listRemoteTargets())
    ])
    setSummary(nextSummary)
    setTargets(nextTargets)
  }, [])

  const refreshAfterJob = useCallback(() => void refresh().catch(() => {}), [refresh])

  useEffect(() => {
    void refresh().catch((failure) => setError(failure instanceof Error ? failure.message : String(failure)))
  }, [refresh])

  // 任务进度：扫描/备份在跑时按钮置灰，结束后刷新数字
  useEffect(() => {
    if (!getApi()) return
    let wasRunning = false
    const tick = async () => {
      try {
        const [list, state] = await Promise.all([
          call((api) => api.listJobs()),
          call((api) => api.getSyncAllState())
        ])
        const busy = state.running || list.some((job) => job.running && (job.id === 'scan' || job.id === 'upload' || job.id === 'restore' || job.id === 'steamRestore'))
        setRunning(busy)
        setSyncRunning(state.running)
        if (!state.running) setStopping(false)
        setLast(state.running ? null : state.last)
        if (!state.running) setNote('')
        if (state.error) {
          setError(state.error)
        }
        if (wasRunning && !busy) void refresh().catch(() => {})
        wasRunning = busy
      } catch {
        // 忽略：下一轮再看
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1200)
    return () => clearInterval(timer)
  }, [refresh])

  const startSync = async () => {
    setError('')
    setNote('')
    setLast(null)
    try {
      // 后端立即返回，真正的活交给后台；界面靠任务状态自动更新
      const ack = await call((api) => api.syncAll())
      if (!ack.started) {
        setError(ack.error ?? '同步没能启动')
        return
      }
      setRunning(true)
      setSyncRunning(true)
      setNote('已开始同步，进度看上面的任务条')
    } catch (failure) {
      setError(describeError(failure instanceof Error ? failure.message : String(failure)))
    }
  }

  const result = last && describeSyncResult(last)
  const total = summary?.indexedCount ?? 0
  const addressCount = targets.length

  const big = { size: 20, 'aria-hidden': true } as const
  return (
    <div className="settings-page sync-stack">
      {/* 进度只在这一页显示；离开页面任务照常跑，回来还能看到 */}
      <JobCenter onFinished={refreshAfterJob} />

      <SettingsGroup title="同步">
        <SettingsCard
          icon={<GameControllerIcon {...big} />}
          title={`图库里 ${total} 张截图`}
          description={
            addressCount === 0
              ? '还没有备份地址：先去设置里加一个（本机盘、NAS 共享或 WebDAV 都行）'
              : `将新截图备份到 ${addressCount} 个地址，取回本机缺少的截图。两边已有的截图都会保留。`
          }
        >
          {syncRunning ? (
            <button disabled={stopping} onClick={() => {
              setStopping(true)
              void call((api) => api.cancelSyncAll()).catch((failure) => {
                setStopping(false)
                setError(failure instanceof Error ? failure.message : String(failure))
              })
            }}>{stopping ? '正在停止…' : '停止本轮同步'}</button>
          ) : (
            <button className="primary" disabled={running || addressCount === 0} onClick={() => void startSync()}>
              {!running && <ArrowClockwiseIcon size={16} />}
              {running ? '任务进行中…' : result?.retry ? '重新同步（双向）' : '一键同步（双向）'}
            </button>
          )}
        </SettingsCard>
        {note || result ? (
          <p className={result?.retry || last?.cancelled || error ? 'set-meta' : 'set-meta set-ok'} role="status">
            {result?.summary ?? note}
          </p>
        ) : null}
        {result && result.steps.length > 0 && (
          <ul className="sync-steps">
            {result.steps.map((step) => (
              <li key={step.step} className={step.ok ? 'ok' : 'warn'}>
                {step.ok ? <CheckCircleIcon size={15} weight="fill" /> : <WarningCircleIcon size={15} />}
                <span>
                  {step.step === 'push' ? '推送' : step.step === 'pull' ? '取回' : '写回 Steam'}：{step.detail}
                </span>
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p className="set-meta set-error" role="alert">
            <WarningCircleIcon size={14} /> {error}
          </p>
        )}
      </SettingsGroup>

      {targets.length > 0 && (
        <RemoteToLibrary targets={targets} disabled={running} onDone={refreshAfterJob} />
      )}

      <SettingsGroup
        title="备份地址"
        actions={<span className="set-pill" data-tone={targets.length > 0 ? 'ok' : undefined}>{targets.length > 0 ? `${targets.length} 个` : '未配置'}</span>}
      >
        {targets.length === 0 ? (
          <SettingsCard icon={<CloudArrowUpIcon {...big} />} title="还没有地址" description="每个地址单独看进度；某个地址取不到只跳过它。去「设置」里添加" />
        ) : (
          targets.map((target) => {
            const missing = Math.max(0, total - target.verified)
            const ok = target.connected && missing === 0
            return (
              <SettingsCard
                key={target.remoteId}
                icon={ok ? <CheckCircleIcon {...big} weight="fill" className="target-state ok" /> : <WarningCircleIcon {...big} className="target-state warn" />}
                title={<code title={target.baseUrl}>{target.baseUrl}</code>}
                description={`${target.kind === 'folder' ? '文件夹' : 'WebDAV'} · ${
                  !target.connected ? '取不到' : missing === 0 ? `已同步 ${target.verified} 张` : `已同步 ${target.verified} · 缺 ${missing}`
                }`}
              />
            )
          })
        )}
      </SettingsGroup>
    </div>
  )
}
