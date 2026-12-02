import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { AppError } from '@shared/errors'
import { isInsideRoot } from './asset-paths'
import {
  hashFile, resolveCaptureTime, SUPPORTED_IMAGE_EXTENSIONS,
  type ScanCandidate, type ScanFailure, type ScanOutcome, type ScanRequest
} from '../steam/scanner'

export async function validateImageFolder(path: string): Promise<string> {
  if (isAbsolute(path)) {
    try {
      const root = await realpath(path)
      if ((await lstat(root)).isDirectory()) return root
    } catch {
      // 由调用方统一报告不可读目录。
    }
  }
  throw new AppError('LIB_PATH_INVALID', '请选择可读取的图片文件夹')
}

export async function scanImageFolder(request: ScanRequest, excludedRoots: readonly string[]): Promise<ScanOutcome> {
  const root = await validateImageFolder(request.rootPath)
  const excluded = await Promise.all(excludedRoots.map((path) => realpath(path).catch(() => path)))
  const isExcluded = (path: string) => excluded.some((folder) => isInsideRoot(folder, path))
  if (isExcluded(root)) throw new AppError('LIB_PATH_INVALID', '图片来源不能位于应用数据、图库或备份目录内')

  const gameKey = `folder-${request.sourceId}`
  const accountId = 'folders'
  const candidates: ScanCandidate[] = []
  const failures: ScanFailure[] = []
  const directories = [root]
  let processed = 0
  const cancelled = () => request.shouldCancel?.() === true

  while (directories.length > 0 && !cancelled()) {
    const folder = directories.pop()!
    const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      failures.push({ relativePath: relative(root, folder) || '.', message: error instanceof Error ? error.message : String(error) })
      return []
    })
    const files = []
    for (const entry of entries) {
      if (cancelled()) break
      if ((!entry.isDirectory() && !entry.isFile()) || entry.isSymbolicLink()) continue
      const path = join(folder, entry.name)
      if (isExcluded(path)) continue
      if (entry.isDirectory()) {
        directories.push(path)
        continue
      }
      const ext = extname(entry.name).toLowerCase()
      if (SUPPORTED_IMAGE_EXTENSIONS.includes(ext)) files.push({ path, ext })
    }

    for (let offset = 0; offset < files.length && !cancelled(); offset += 8) {
      const batch = files.slice(offset, offset + 8)
      const read = await Promise.all(batch.map(async ({ path, ext }): Promise<ScanCandidate | null> => {
        const relativePath = relative(root, path).split(sep).join('/')
        try {
          const file = await lstat(path)
          if (!file.isFile()) return null
          const known = request.knownHashes?.get(relativePath)
          const sha256 = known?.size === file.size && Math.abs(known.mtimeMs - file.mtimeMs) < 1
            ? known.sha256 : await hashFile(path)
          const capture = resolveCaptureTime(undefined, file.mtimeMs, relativePath)
          return {
            accountId, gameKey, sourceId: request.sourceId, relativePath, absolutePath: path,
            thumbnailAbsolutePath: null, size: file.size, mtimeMs: file.mtimeMs, ext,
            width: null, height: null, capturedAt: capture.value, captureTimeSource: capture.source, sha256
          }
        } catch (error) {
          failures.push({ relativePath, message: error instanceof Error ? error.message : String(error) })
          return null
        }
      }))
      for (const candidate of read) if (candidate) candidates.push(candidate)
      processed += batch.length
      request.onProgress?.({
        phase: 'hashing', processed, total: null,
        currentFile: relative(root, batch[batch.length - 1]!.path),
        failed: failures.length
      })
    }
  }
  return {
    profiles: [{ accountId, steamId64: null, accountName: null, personaName: '普通截图目录' }],
    games: [{ gameKey, appId: null, kind: 'image-folder', name: basename(root) || '普通截图', nameSource: 'fallback', installed: false }],
    candidates, failures, cancelled: cancelled(),
    scannedAccounts: cancelled() || failures.length > 0 ? [] : [accountId]
  }
}
