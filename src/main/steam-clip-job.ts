import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, readdir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { app, dialog } from 'electron'
import { isInsideRoot } from '@core/library/asset-paths'
import { listSources } from '@core/library/index-writer'
import { listGames } from '@core/library/queries'
import { readAppManifest } from '@core/steam/vdf-files'
import { discoverSteamRoots } from '@core/steam/discovery'
import { parseGameDirectory, gameKeyFor, hashFile } from '@core/steam/scanner'
import { clipCoverPath, scanClipFolders, steamClipsDirectory, type ClipFolder, type SteamClip } from '@core/steam/clips'
import { createClipPreview, discardClipPreview } from '@core/steam/clip-video'
import { AppError } from '@shared/errors'
import { mediaRange, STEAM_CLIP_ID, steamClipUrl, type SteamClipCatalog, type SteamMediaKind, type SteamMediaRange } from '@shared/steam-clip'
import { getAppContext } from './app-context'
import { appMediaTools } from './media-tools'
import { resolveProtectedRoots } from './paths'

let catalog = new Map<string, SteamClip>()
const MEDIA_FOLDERS = [['clips', 'clip'], ['video', 'background']] as const
interface CustomMediaRoot {
  path: string
  kind: SteamMediaKind | null
}
let customRoot: CustomMediaRoot | null = null
let active: AbortController | null = null
let preview: { id: string; revision: string; folder: string; file: string; range?: SteamMediaRange } | null = null
let exporting = false
let cacheInitialized = false

function roots() {
  const { database } = getAppContext()
  return discoverSteamRoots(listSources(database.db).map(source => source.rootPath))
}

function knownClip(payload: unknown): SteamClip {
  const id = (payload as { id?: unknown } | null)?.id
  if (typeof id !== 'string' || !STEAM_CLIP_ID.test(id)) throw new AppError('IPC_INVALID_INPUT')
  const clip = catalog.get(id)
  if (!clip) throw new AppError('CLIP_UNAVAILABLE')
  return clip
}

function customProtectionRoot(source: CustomMediaRoot): string {
  const parent = dirname(source.path)
  return source.kind && basename(parent).toLowerCase() === 'gamerecordings' ? parent : source.path
}

async function customMediaFolders(source: CustomMediaRoot): Promise<ClipFolder[]> {
  const results: ClipFolder[] = []
  for (const [name, kind] of MEDIA_FOLDERS) {
    if (source.kind && source.kind !== kind) continue
    const path = source.kind
      ? await steamClipsDirectory(source.path)
      : await steamClipsDirectory(source.path, name)
    if (path) results.push({
      path, kind, steamRoot: customProtectionRoot(source), accountId: null, accountName: '自选目录'
    })
  }
  return results
}

export async function listSteamClips(): Promise<SteamClipCatalog> {
  const folders = new Map<string, ClipFolder>()
  let failed = 0
  const keyFor = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path
  for (const discovered of roots()) {
    if (!discovered.exists) {
      if (discovered.kind === 'manual') failed += 1
      continue
    }
    try {
      const root = await realpath(discovered.rootPath)
      for (const account of discovered.accounts) {
        for (const [name, kind] of MEDIA_FOLDERS) {
          const path = await steamClipsDirectory(root, 'userdata', account.accountId, 'gamerecordings', name)
          if (!path) continue
          folders.set(keyFor(path), {
            path, kind, steamRoot: root, accountId: account.accountId,
            accountName: account.personaName || account.accountName || `账号 ${account.accountId}`
          })
        }
      }
    } catch {
      failed += 1
    }
  }
  if (customRoot) {
    try {
      const selected = await customMediaFolders(customRoot)
      if (!selected.length) failed += 1
      for (const folder of selected) {
        if (!folders.has(keyFor(folder.path))) folders.set(keyFor(folder.path), folder)
      }
    } catch {
      failed += 1
    }
  }
  const { clips, unreadableFolders } = await scanClipFolders([...folders.values()])
  const knownNames = new Map(listGames(getAppContext().database.db).map(game => [game.gameKey, game.name]))
  const manifests = new Map<string, string>()
  const result = clips.map(clip => {
    const game = parseGameDirectory(clip.gameId)
    const key = game && gameKeyFor(game.kind, game.gameId)
    let gameName = key ? knownNames.get(key) : undefined
    if (!gameName && clip.folder.steamRoot && game?.kind === 'steam') {
      const manifest = join(clip.folder.steamRoot, 'steamapps', `appmanifest_${clip.gameId}.acf`)
      if (!manifests.has(manifest)) {
        try {
          manifests.set(manifest, readAppManifest(manifest).name || '')
        } catch {
          manifests.set(manifest, '')
        }
      }
      gameName = manifests.get(manifest)
    }
    return {
      id: clip.id, kind: clip.folder.kind, gameId: clip.gameId, gameName: gameName || `游戏 ${clip.gameId}`,
      accountId: clip.folder.accountId, accountName: clip.folder.accountName,
      capturedAt: clip.capturedAt, durationSeconds: clip.durationSeconds,
      sourceStartSeconds: clip.sourceStartSeconds, state: clip.state,
      coverUrl: clip.hasCover ? steamClipUrl('cover', clip.id) : null
    }
  })
  catalog = new Map(clips.map(clip => [clip.id, clip]))
  return { clips: result, hasCustomFolder: customRoot !== null, unreadableFolders: unreadableFolders + failed }
}

export async function pickSteamClips(): Promise<SteamClipCatalog | null> {
  const picked = await dialog.showOpenDialog({ title: '选择 Steam 录制目录', properties: ['openDirectory'] })
  if (picked.canceled || !picked.filePaths[0]) return null
  const root = await realpath(picked.filePaths[0]).catch(() => null)
  if (!root || !(await lstat(root).catch(() => null))?.isDirectory()) throw new AppError('CLIP_FOLDER_INVALID')
  const kind = MEDIA_FOLDERS.find(([name]) => name === basename(root).toLowerCase())?.[1] ?? null
  const source = { path: root, kind }
  if (!(await customMediaFolders(source).catch(() => [])).length) throw new AppError('CLIP_FOLDER_INVALID')
  customRoot = source
  return listSteamClips()
}

export function clearSteamClipsFolder(): Promise<SteamClipCatalog> {
  customRoot = null
  return listSteamClips()
}

async function prepareCache(root: string): Promise<void> {
  if (cacheInitialized) return
  try {
    if (!(await lstat(root)).isDirectory()) throw new AppError('LIB_PATH_INVALID')
    const old = await readdir(root, { withFileTypes: true })
    for (const entry of old) {
      if (entry.isDirectory() && /^preview-[a-zA-Z0-9]{6}$/.test(entry.name)) {
        await discardClipPreview(join(root, entry.name))
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
  }
  cacheInitialized = true
}

function readRange(payload: unknown, clip: SteamClip): SteamMediaRange | undefined {
  const range = (payload as { range?: Partial<SteamMediaRange> | null })?.range
  if (clip.folder.kind === 'clip') {
    if (range !== undefined) throw new AppError('CLIP_RANGE_INVALID')
    return
  }
  const selected = mediaRange(range?.startSeconds, range?.endSeconds, clip.durationSeconds ?? 0)
  if (!selected) throw new AppError('CLIP_RANGE_INVALID')
  return selected
}

export async function prepareSteamClip(payload: unknown): Promise<{ videoUrl: string; revision: string }> {
  const clip = knownClip(payload)
  if (active || exporting) throw new AppError('JOB_RUNNING')
  if (clip.state !== 'ready') throw new AppError('CLIP_UNAVAILABLE')
  const range = readRange(payload, clip)
  const tools = appMediaTools()
  const controller = new AbortController()
  active = controller
  try {
    if (preview) {
      await discardClipPreview(preview.folder)
      preview = null
    }
    const root = join(app.getPath('userData'), 'steam-clip-previews')
    await prepareCache(root)
    const result = await createClipPreview(clip, root, controller.signal, tools, range)
    if (controller.signal.aborted) {
      await discardClipPreview(result.folder)
      throw new AppError('CLIP_CANCELLED')
    }
    const revision = randomUUID()
    preview = { id: clip.id, revision, range, ...result }
    return { videoUrl: steamClipUrl('video', clip.id, revision), revision }
  } catch (error) {
    if (controller.signal.aborted) throw new AppError('CLIP_CANCELLED')
    throw error
  } finally {
    active = null
  }
}

export function cancelSteamClip(): null {
  active?.abort()
  return null
}

export async function exportSteamClip(payload: unknown): Promise<{ fileName: string } | null> {
  const clip = knownClip(payload)
  if (active || exporting) throw new AppError('JOB_RUNNING')
  const current = preview
  const revision = (payload as { revision?: unknown })?.revision
  if (!current || current.id !== clip.id || current.revision !== revision) throw new AppError('CLIP_UNAVAILABLE')

  exporting = true
  try {
    const suffix = current.range ? `_${current.range.startSeconds}s-${current.range.endSeconds}s` : ''
    const saved = await dialog.showSaveDialog({
      title: '导出 Steam 视频', defaultPath: join(app.getPath('videos'), `${clip.name}${suffix}.mp4`),
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    })
    if (saved.canceled || !saved.filePath) return null
    const name = basename(saved.filePath)
    const fileName = extname(name).toLowerCase() === '.mp4' ? name : `${name}.mp4`
    const directory = await realpath(dirname(saved.filePath))
    const protectedRoots = [
      ...roots().filter(root => root.exists).map(root => root.rootPath),
      ...resolveProtectedRoots(getAppContext().paths), clip.folder.steamRoot ?? clip.folder.path
    ]
    if (customRoot) protectedRoots.push(customProtectionRoot(customRoot))
    for (const root of protectedRoots) {
      const actual = await realpath(root).catch(() => null)
      if (isInsideRoot(root, directory) || (actual && isInsideRoot(actual, directory))) {
        throw new AppError('LIB_PATH_INVALID')
      }
    }
    const destination = join(directory, fileName)
    try {
      const expected = await hashFile(current.file)
      await copyFile(current.file, destination, constants.COPYFILE_EXCL)
      const exported = await lstat(destination)
      try {
        if (await hashFile(destination) !== expected) throw new AppError('LIB_HASH_MISMATCH')
      } catch (error) {
        const latest = await lstat(destination).catch(() => null)
        if (latest && latest.ino === exported.ino && latest.dev === exported.dev) {
          await unlink(destination).catch(() => undefined)
        }
        throw error
      }
    } catch (error) {
      if (error instanceof AppError) throw error
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'EEXIST') throw new AppError('CLIP_EXPORT_EXISTS')
      if (code === 'ENOSPC') throw new AppError('LIB_DISK_FULL')
      throw new AppError('CLIP_EXPORT_FAILED')
    }
    return { fileName }
  } finally {
    exporting = false
  }
}

export async function resolveClipMedia(kind: 'cover' | 'video', id: string, revision: string | null): Promise<string | null> {
  if (!STEAM_CLIP_ID.test(id)) return null
  const clip = catalog.get(id)
  if (kind === 'video') return clip && preview?.id === id && preview.revision === revision ? preview.file : null
  return clip?.hasCover ? clipCoverPath(clip) : null
}

export function disposeSteamClips(): void {
  cancelSteamClip()
  const folder = preview?.folder
  preview = null
  if (folder) void discardClipPreview(folder)
}
