/**
 * 按需取回：本机没有这张原图时，从备份地址下载到内部缓存再给界面用。
 *
 * 场景：换电脑/清理过本地副本后，索引里还有这张图，但文件只在备份里。
 * 以前这种情况界面直接显示「原图不可用」；现在第一次请求时自动取回并登记副本。
 * 只下载这一张，不整库拉取；并发请求同一个 assetId 会合并成一次下载。
 */
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveExistingAssetPath } from '@core/library/asset-paths'
import { hashExistingFile, managedRelativePath, upsertLocalCopy } from '@core/library/archive'
import type { SqliteDatabase } from '@core/db/sqlite'
import { getAppContext } from './app-context'
import { ensureLibraryRoot, openRemote } from './sync-job'

const inflight = new Map<string, Promise<string | null>>()

export function materializeAsset(assetId: string): Promise<string | null> {
  const existing = inflight.get(assetId)
  if (existing) return existing
  const task = run(assetId).finally(() => inflight.delete(assetId))
  inflight.set(assetId, task)
  return task
}

async function run(assetId: string): Promise<string | null> {
  const { database } = getAppContext()
  const db: SqliteDatabase = database.db

  const asset = db
    .prepare('SELECT account_key AS accountKey, game_key AS gameKey, sha256, ext, bytes FROM assets WHERE asset_id = ?')
    .get(assetId) as { accountKey: string; gameKey: string; sha256: string; ext: string; bytes: number } | undefined
  if (!asset) return null

  const objects = db
    .prepare(
      `SELECT ro.object_key AS objectKey, ro.remote_id AS remoteId
         FROM remote_objects ro
        WHERE ro.asset_id = ? AND ro.publish_status = 'verified'
        ORDER BY ro.verified_at DESC`
    )
    .all(assetId) as { objectKey: string; remoteId: string }[]
  if (objects.length === 0) return null

  const libraryRoot = ensureLibraryRoot()
  const relativePath = managedRelativePath({
    accountKey: String(asset.accountKey),
    gameKey: String(asset.gameKey),
    sha256: String(asset.sha256),
    ext: String(asset.ext)
  })
  const target = join(libraryRoot, ...relativePath.split('/'))
  const register = () => upsertLocalCopy(db, {
    assetId, libraryRoot, relativePath, bytes: asset.bytes, sha256: asset.sha256,
    verifiedAt: new Date().toISOString()
  })
  const existing = await resolveExistingAssetPath(libraryRoot, relativePath).catch(() => null)
  if (existing) {
    const info = await stat(existing).catch(() => null)
    if (!info?.isFile() || info.size !== asset.bytes || await hashExistingFile(existing) !== asset.sha256) return null
    register()
    return existing
  }
  for (const object of objects) {
    const temporary = join(libraryRoot, 'staging', `${randomUUID()}.part`)
    try {
      const remote = await openRemote(object.remoteId)
      await mkdir(dirname(temporary), { recursive: true })
      const downloaded = await remote.store.downloadToFile(object.objectKey, temporary)
      if (!downloaded || downloaded.bytes !== asset.bytes || downloaded.sha256 !== asset.sha256) continue
      await mkdir(dirname(target), { recursive: true })
      await copyFile(temporary, target, constants.COPYFILE_EXCL)
      register()
      return target
    } catch {
      // 某个地址离线或对象已被移除时，继续试其它已校验的备份。
    } finally {
      await rm(temporary, { force: true }).catch(() => {})
    }
  }
  return null
}
