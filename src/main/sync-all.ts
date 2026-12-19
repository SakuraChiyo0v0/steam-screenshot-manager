/**
 * 一键同步（双向）。
 *
 * 用户的心智模型只有一句：**让 Steam 和备份地址互为并集**。
 *
 *   1. 推：扫描 Steam 来源 → 把本机有、备份没有的截图推到**每个**备份地址；
 *   2. 收：从备份地址读清单 → 把备份有、本机没有的截图取回本机；
 *   3. 写回：本机已有、但 Steam 里缺的图（换机/重装后常见）写回 Steam。
 *
 * 三条都不做删除：不会因为哪边少了就删另一边。
 * 第 3 步会改 Steam 的索引，因此**Steam 在运行时会跳过**并如实报告，不会偷偷动它。
 */
import { appendFileSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '@shared/errors'
import { listSources } from '@core/library/index-writer'
import { readSettings } from '@core/settings/settings-store'
import { completeGameNamesFromCache } from '@core/steam/app-names'
import { getAppContext } from './app-context'
import { cancelScan, startScan, getScanStatus } from './scan-job'
import { cancelUpload, getUploadStatus, remoteTargets, runUpload } from './sync-job'
import { cancelRestore, getRestoreStatus, runRestore, scanRemoteCatalog } from './restore-job'
import {
  cancelSteamScreenshotRestore,
  getSteamScreenshotTargets,
  previewSteamScreenshotRestore,
  runSteamScreenshotRestore
} from './steam-screenshot-job'

export interface SyncStepResult {
  readonly step: 'push' | 'pull' | 'writeback'
  readonly ok: boolean
  readonly count: number
  readonly detail: string
}

export interface SyncAllResult {
  readonly sources: number
  readonly targets: number
  /** 推到备份的张数（所有地址合计） */
  readonly backedUp: number
  readonly failed: number
  /** 从备份取回本机的张数 */
  readonly pulled: number
  /** 写回 Steam 的张数；-1 表示跳过 */
  readonly writtenBack: number
  readonly cancelled: boolean
  readonly steps: readonly SyncStepResult[]
}

function steamRunning(): boolean {
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
    const output = execFileSync('tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000
    })
    return output.split(/\r?\n/).some((line) => line.split(',')[0]?.trim().toLowerCase() === '"steam.exe"')
  } catch {
    // 检测不了就当作在运行：宁可不写，也不猜
    return true
  }
}

let stopRequested = false
let cancelActive: (() => unknown) | undefined
let background: { running: boolean; last: SyncAllResult | null; error: string | null } = {
  running: false,
  last: null,
  error: null
}

export function cancelSyncAll(): void {
  if (!background.running) return
  stopRequested = true
  cancelActive?.()
}

async function syncStage<T>(action: () => Promise<T>, cancel: () => unknown): Promise<T> {
  cancelActive = cancel
  try {
    return await action()
  } finally {
    cancelActive = undefined
  }
}

/**
 * 后台跑一次同步，立刻返回。
 *
 * 之前这个 IPC 会一直等到"扫描 + 上传 + 取回"全部做完才返回，动辄十几分钟，
 * 渲染层一直在等同一个 invoke，界面看起来就是卡死。现在只负责启动，
 * 进度交给任务条，界面靠轮询任务状态自然更新。
 */
/** 进度卡住多久算"网络挂了"：超过这个时间没变化就主动停掉，别让它无限等。 */
const STALL_LIMIT_MS = 3 * 60 * 1000

function makeWatchdog(): { check: () => boolean; stop: () => void } {
  let lastSignature = ''
  let lastChangeAt = Date.now()
  let stalled = false
  const timer = setInterval(() => {
    if (stopRequested) return
    const scan = getScanStatus()
    const upload = getUploadStatus()
    const restore = getRestoreStatus()
    const signature = [
      scan.running ? `s:${scan.startedAt}:${scan.processed}` : 's:-',
      upload.running ? `u:${upload.startedAt}:${upload.processed}` : 'u:-',
      restore.running ? `r:${restore.startedAt}:${restore.phase}:${restore.processed}` : 'r:-'
    ].join('|')
    if (signature !== lastSignature) {
      lastSignature = signature
      lastChangeAt = Date.now()
      return
    }
    if (Date.now() - lastChangeAt < STALL_LIMIT_MS) return
    if (scan.running || upload.running || restore.running) {
      stalled = true
      cancelSyncAll()
    }
  }, 10_000)
  timer.unref?.()
  return {
    check: () => stalled,
    stop: () => clearInterval(timer)
  }
}

export function startSyncAll(): { started: boolean; error?: string } {
  if (background.running) {
    return { started: false, error: '同步已经在跑了' }
  }
  stopRequested = false
  background = { running: true, last: null, error: null }
  void (async () => {
    const watchdog = makeWatchdog()
    try {
      background = { running: true, last: background.last, error: null }
      const result = await runSyncAll()
      const stalled = watchdog.check()
      background = {
        running: false,
        last: result,
        error: stalled ? '长时间没有进展，已停止。请检查网络或备份盘。' : null
      }
    } catch (error) {
      background = {
        running: false,
        last: background.last,
        error: error instanceof Error ? error.message : String(error)
      }
    } finally {
      watchdog.stop()
    }
  })()
  return { started: true }
}

export function getSyncAllState(): { running: boolean; last: SyncAllResult | null; error: string | null } {
  return background
}

/**
 * 删掉「Steam 来源里已经有同一张图」的内部副本。
 *
 * 恢复流程以前会把下载下来的原图长期留在用户数据目录；写回 Steam 之后那份就是重复的，
 * 这里按「来源里已存在同指纹文件」精确删除，只动副本记录与它指向的文件。
 */
function cleanupRedundantCopies(): number {
  const { database } = getAppContext()
  const settings = readSettings(database.db)
  const libraryRoot = settings.libraryRoot
  if (!libraryRoot) return 0

  const rows = database.db
    .prepare(
      `SELECT lc.local_copy_id AS id, lc.relative_path AS relativePath, lc.bytes AS bytes,
              s.root_path AS sourceRoot, sf.relative_path AS sourceRel
         FROM local_copies lc
         JOIN assets a ON a.asset_id = lc.asset_id
         JOIN source_files sf ON sf.asset_id = a.asset_id AND sf.present = 1
         JOIN sources s ON s.source_id = sf.source_id
        WHERE lc.library_root = ? AND s.kind <> 'image-folder'
        GROUP BY lc.local_copy_id`
    )
    .all(libraryRoot) as {
    id: string
    relativePath: string
    bytes: number
    sourceRoot: string
    sourceRel: string
  }[]

  if (rows.length === 0) return 0
  const remove = database.db.prepare('DELETE FROM local_copies WHERE local_copy_id = ?')
  let cleaned = 0
  const log: string[] = []
  for (const row of rows) {
    try {
      // 硬性安全条件：Steam 来源里必须真的存在这份原图，且大小与副本一致。
      // 任何一条对不上就不删——宁可多占一份空间，也不能只剩一份还被删掉。
      const sourcePath = join(row.sourceRoot, ...String(row.sourceRel).split(/[\\/]/))
      const info = statSync(sourcePath)
      if (!info.isFile() || info.size !== Number(row.bytes)) {
        continue
      }
      rmSync(join(libraryRoot, ...row.relativePath.split('/')), { force: true })
      remove.run(row.id)
      log.push(row.relativePath)
      cleaned += 1
    } catch {
      // 单个失败不影响其余
    }
  }
  if (log.length > 0) {
    try {
      const { paths } = getAppContext()
      const logDir = join(paths.dataDir, 'logs')
      mkdirSync(logDir, { recursive: true })
      appendFileSync(join(logDir, 'cleanup-copies.log'), `${new Date().toISOString()} 清理 ${log.length} 份临时副本\n${log.join('\n')}\n`)
    } catch {
      // 日志失败不影响主流程
    }
  }
  return cleaned
}

async function runSyncAll(): Promise<SyncAllResult> {
  if (getScanStatus().running || getUploadStatus().running || getRestoreStatus().running) {
    throw new AppError('JOB_RUNNING', '同步已经在跑了，等它结束再点')
  }

  const { database } = getAppContext()
  const sources = listSources(database.db)
  const targets = remoteTargets().filter((target) => target.connected)
  if (targets.length === 0) {
    throw new AppError('IPC_INVALID_INPUT', '还没有可用的备份地址')
  }

  const steps: SyncStepResult[] = []
  let scannedSources = 0
  let failedSources = 0
  let backedUp = 0
  let failed = 0
  let pulled = 0
  let writtenBack = -1
  const finish = (): SyncAllResult => ({
    sources: scannedSources, targets: targets.length, backedUp, failed, pulled, writtenBack,
    cancelled: stopRequested, steps
  })

  // ---- 1) 推：扫描 → 上传 ----
  for (const source of sources) {
    try {
      const result = await syncStage(() => startScan({ sourceId: source.sourceId, accountIds: [] }), cancelScan)
      if (result.cancelled) stopRequested = true
      else if (result.failures === 0) scannedSources += 1
      else failedSources += 1
    } catch {
      failedSources += 1
    }
    if (stopRequested) return finish()
  }
  try {
    const summary = await syncStage(() => runUpload({}), cancelUpload)
    if (summary.cancelled) stopRequested = true
    backedUp = summary.verified
    failed = summary.failed + (summary.unavailableTargets?.length ?? 0) + failedSources
    steps.push({
      step: 'push',
      ok: failed === 0,
      count: backedUp,
      detail:
        summary.cancelled ? `已停止推送，完成 ${backedUp} 张`
          : failed === 0
          ? `已推到 ${targets.length} 个备份地址`
          : `有 ${failed} 项未完成${failedSources > 0 ? `（${failedSources} 个来源扫描失败）` : ''}，${(summary.unavailableTargets ?? []).join('、') || '详情见任务条'}`
    })
  } catch (error) {
    steps.push({ step: 'push', ok: false, count: 0, detail: error instanceof Error ? error.message : String(error) })
  }

  if (stopRequested) return finish()

  // ---- 2) 收：逐个核对备份清单 ----
  let remaining = 200
  const details: string[] = []
  let pullOk = true
  for (const target of targets) {
    try {
      const catalog = await syncStage(() => scanRemoteCatalog(target.remoteId), cancelRestore)
      if (stopRequested) break
      const missing = catalog.games.reduce((sum, game) => sum + game.assets - game.alreadyLocal, 0)
      if (catalog.invalidRecords) {
        pullOk = false
        details.push(`${target.baseUrl} 有 ${catalog.invalidRecords} 份清单记录不可读`)
      }
      if (missing === 0) continue
      if (missing > remaining) {
        details.push(`${target.baseUrl} 待取回 ${missing} 张，可在「从备份取回」中选择`)
        continue
      }
      const result = await syncStage(() => runRestore({ remoteId: target.remoteId, autoLimit: remaining }), cancelRestore)
      if (result.cancelled) stopRequested = true
      pulled += result.restored
      remaining -= result.total
      if (result.failed > 0 || result.abortedByAuth) {
        pullOk = false
        details.push(`${target.baseUrl} 取回未完成（失败 ${result.failed} 张）`)
      }
    } catch (error) {
      if (error instanceof AppError && error.code === 'JOB_CANCELLED') stopRequested = true
      else {
        pullOk = false
        details.push(`${target.baseUrl}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (stopRequested) break
  }
  if (stopRequested) details.push('已停止取回')
  steps.push({
    step: 'pull',
    ok: pullOk,
    count: pulled,
    detail: [pulled > 0 ? `已取回 ${pulled} 张` : '', ...details].filter(Boolean).join('；') || '备份里没有缺图'
  })

  if (stopRequested) return finish()

  // ---- 3) 写回：本机有、Steam 里缺的 ----
  try {
    const candidates = getSteamScreenshotTargets()
    if (candidates.length === 0) {
      steps.push({ step: 'writeback', ok: true, count: 0, detail: '未找到本机 Steam。请检查 Steam 安装目录后重新同步。' })
    } else if (steamRunning()) {
      steps.push({ step: 'writeback', ok: true, count: 0, detail: '未能确认 Steam 已退出。请完全退出 Steam 后重新同步。' })
    } else {
      const target = candidates[0]!
      // 挑"本机真的有副本"的那个账号；Steam 可能同时有匿名目录与真实账号
      const pickWithCopies = (accounts: { accountId: string }[]): string | undefined => {
        const { database } = getAppContext()
        const settings = readSettings(database.db)
        const root = settings.libraryRoot ?? ''
        if (!root) return accounts[0]?.accountId
        const count = database.db.prepare(
          `SELECT COUNT(*) AS n FROM assets a
             JOIN local_copies lc ON lc.asset_id = a.asset_id AND lc.present = 1 AND lc.library_root = ?
            WHERE a.account_key = ?`
        )
        let best: string | undefined
        let bestCount = 0
        for (const account of accounts) {
          const row = count.get(root, `steam-${account.accountId}`) as { n: number } | undefined
          const n = Number(row?.n ?? 0)
          if (n > bestCount) {
            bestCount = n
            best = account.accountId
          }
        }
        return best ?? accounts[0]?.accountId
      }
      const accountId = pickWithCopies(target.accounts)
      if (!accountId) {
        steps.push({ step: 'writeback', ok: true, count: 0, detail: '未找到可用账号。请先登录一次 Steam，完全退出后重新同步。' })
      } else {
        // 写回只关心"本机有副本"的游戏，直接从数据库取，不用去远端扫一遍记录
        const settings = readSettings(database.db)
        const localGames = database.db
          .prepare(
            `SELECT DISTINCT a.game_key AS gameKey
               FROM assets a
               JOIN local_copies lc ON lc.asset_id = a.asset_id AND lc.present = 1 AND lc.library_root = ?
              WHERE a.account_key = ?`
          )
          .all(settings.libraryRoot ?? '', `steam-${accountId}`) as { gameKey: string }[]
        const gameKeys = localGames.map((row) => String(row.gameKey))
        if (gameKeys.length === 0) {
          writtenBack = 0
          steps.push({ step: 'writeback', ok: true, count: 0, detail: '本机图库里没有需要写回此 Steam 账号的截图' })
        } else {
          const preview = await previewSteamScreenshotRestore({ targetId: target.id, accountId, gameKeys })
          if (stopRequested) return finish()
          const result = preview.added > 0
            ? await syncStage(() => runSteamScreenshotRestore(preview.planId), cancelSteamScreenshotRestore)
            : null
          writtenBack = result?.restored ?? 0
          if (result?.cancelled) stopRequested = true
          steps.push({ step: 'writeback', ok: true, count: writtenBack, detail: `写回 Steam ${writtenBack} 张` })
        }
      }
    }
  } catch (error) {
    steps.push({ step: 'writeback', ok: false, count: 0, detail: error instanceof Error ? error.message : String(error) })
  }

  // 写回 Steam 之后，内部分缓存里的原图已经"搬进" Steam 来源目录了：
  // 重新扫一次来源让索引认得它们，然后把这些临时副本删掉，别让它长期占着用户数据目录。
  if (stopRequested) return finish()
  if (writtenBack > 0) {
    try {
      for (const source of sources.filter((item) => item.kind !== 'image-folder')) {
        const result = await syncStage(() => startScan({ sourceId: source.sourceId, accountIds: [] }), cancelScan)
          .catch(() => undefined)
        if (result?.cancelled || stopRequested) {
          stopRequested = true
          return finish()
        }
      }
      const cleaned = cleanupRedundantCopies()
      if (cleaned > 0) {
        const step = steps.findIndex(({ step }) => step === 'writeback')
        if (step >= 0) {
          steps[step] = { step: 'writeback', ok: true, count: writtenBack, detail: `写回 Steam ${writtenBack} 张，清理临时副本 ${cleaned} 份` }
        }
      }
    } catch {
      // 清理失败不影响主流程
    }
  }

  // 同步完成后用本地名称缓存补一次名字（离线可用，不会联网）
  try {
    completeGameNamesFromCache(database.db, new Date().toISOString())
  } catch {
    // 忽略
  }

  return finish()
}
