import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, readdir, realpath, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { app, dialog } from 'electron'
import { isInsideRoot } from '@core/library/asset-paths'
import { supportsD3d11va, verifyMediaTools } from '@core/media/ffmpeg-tools'
import { listSources } from '@core/library/index-writer'
import { listGames } from '@core/library/queries'
import { readAppManifest } from '@core/steam/vdf-files'
import { discoverSteamRoots } from '@core/steam/discovery'
import { parseGameDirectory, gameKeyFor, hashFile } from '@core/steam/scanner'
import { clipCoverPath, clipFragmentPath, clipFragmentStream, readClipSession, scanClipFolders, selectClipTracks, steamClipsDirectory, type ClipFolder, type ClipSession, type SteamClip } from '@core/steam/clips'
import { createClipMp4, createCompatibleClipFragment, discardClipMp4 } from '@core/steam/clip-video'
import { AppError } from '@shared/errors'
import { mediaRange, STEAM_CLIP_ID, STEAM_COMPATIBLE_WINDOW_SECONDS, steamClipUrl, type SteamClipCatalog, type SteamClipExportState, type SteamClipExportTarget, type SteamClipPlayback, type SteamMediaKind, type SteamMediaRange } from '@shared/steam-clip'
import { getAppContext } from './app-context'
import { appMediaTools } from './media-tools'
import { resolveProtectedRoots } from './paths'

let catalog = new Map<string, SteamClip>()
const MEDIA_FOLDERS = [['clips', 'clip'], ['video', 'background']] as const
const COMPATIBLE_CACHE_SIZE = 3
interface CustomMediaRoot {
  path: string
  kind: SteamMediaKind | null
}
let customRoot: CustomMediaRoot | null = null
let active: AbortController | null = null
interface PreparedClip {
  readonly id: string
  readonly revision: string
  readonly file?: { folder: string; file: string }
  readonly fragments?: { directory: string; tracks: readonly (readonly string[])[] }
  readonly compatible?: CompatibleClip
}

interface CompatibleClip {
  readonly session: ClipSession
  readonly cacheRoot: string
  readonly tools: ReturnType<typeof appMediaTools>
  readonly segmentSeconds: number
  d3d11va: boolean
  readonly signal: AbortController
  readonly recent: Map<number, Uint8Array<ArrayBuffer>>
  current?: AbortController
}

interface ActiveClipExport extends SteamClipExportTarget {
  readonly controller: AbortController
  stage: SteamClipExportState['stage']
  progress: number | null
}

let preview: PreparedClip | null = null
let exporting: ActiveClipExport | null = null
let cacheInitialized = false

function roots() {
  const { database } = getAppContext()
  return discoverSteamRoots(listSources(database.db).filter(source => source.kind !== 'image-folder').map(source => source.rootPath))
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
        await discardClipMp4(join(root, entry.name))
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
  }
  cacheInitialized = true
}

function readRange(payload: unknown, clip: SteamClip): SteamMediaRange | undefined {
  const range = (payload as { range?: Partial<SteamMediaRange> | null })?.range
  if (range === undefined && clip.folder.kind === 'clip') return
  const selected = mediaRange(range?.startSeconds, range?.endSeconds, clip.durationSeconds ?? 0)
  if (!selected) throw new AppError('CLIP_RANGE_INVALID')
  return selected
}

export async function prepareSteamClip(payload: unknown): Promise<SteamClipPlayback> {
  const clip = knownClip(payload)
  if (active || exporting) throw new AppError('JOB_RUNNING')
  if (clip.state !== 'ready') throw new AppError('CLIP_UNAVAILABLE')
  const compatible = (payload as { compatible?: unknown }).compatible
  if (compatible !== undefined && typeof compatible !== 'boolean') throw new AppError('IPC_INVALID_INPUT')
  const controller = new AbortController()
  active = controller
  try {
    const previous = preview
    preview = null
    previous?.compatible?.signal.abort()
    if (previous?.file) await discardClipMp4(previous.file.folder)
    const revision = randomUUID()
    const background = clip.folder.kind === 'background'
    const session = await readClipSession(clip).catch(() => { throw new AppError('CLIP_UNAVAILABLE') })
    const selection = selectClipTracks(session)
    controller.signal.throwIfAborted()
    const stream = compatible ? null : clipFragmentStream(session, selection, background)
    if (stream) {
      preview = { id: clip.id, revision, fragments: { directory: session.directory, tracks: selection.tracks } }
      return { revision, stream }
    }
    const root = join(app.getPath('userData'), 'steam-clip-previews')
    await prepareCache(root)
    const tools = appMediaTools()
    if (background) {
      const hevc = /codecs="(?:hev1|hvc1)\./i.test(session.mimeTypes?.[0] ?? '')
      const [, d3d11va] = await Promise.all([
        verifyMediaTools(tools, controller.signal),
        hevc && supportsD3d11va(tools, controller.signal)
      ])
      controller.signal.throwIfAborted()
      const video = 'avc1.42C01F'
      const codecs = session.tracks.length > 1 ? `${video}, mp4a.40.2` : video
      const duration = session.durationSeconds
      const segmentSeconds = hevc && session.segmentSeconds === 3 ? 3 : STEAM_COMPATIBLE_WINDOW_SECONDS
      preview = {
        id: clip.id, revision,
        compatible: { session, cacheRoot: root, tools, d3d11va, segmentSeconds, signal: controller, recent: new Map() }
      }
      return {
        revision,
        stream: {
          start: 0, duration, firstSegmentStart: 0, segmentSeconds, compatible: true,
          segmentCount: Math.ceil(duration / segmentSeconds), mimeTypes: [`video/mp4; codecs="${codecs}"`]
        }
      }
    }
    const file = await createClipMp4(clip, root, controller.signal, tools, { compatiblePreview: true })
    if (controller.signal.aborted) {
      await discardClipMp4(file.folder)
      throw new AppError('CLIP_CANCELLED')
    }
    preview = { id: clip.id, revision, file }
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

function matchingClipExport(payload: unknown): ActiveClipExport | null {
  const target = payload as Partial<SteamClipExportTarget> | null
  if (typeof target?.id !== 'string' || !STEAM_CLIP_ID.test(target.id) ||
      typeof target.revision !== 'string' || !target.revision) {
    throw new AppError('IPC_INVALID_INPUT')
  }
  return exporting?.id === target.id && exporting.revision === target.revision ? exporting : null
}

function canCancelExport(job: ActiveClipExport): boolean {
  return !job.controller.signal.aborted && (job.stage === 'converting' || job.stage === 'verifying')
}

export function getSteamClipExportState(payload: unknown): SteamClipExportState | null {
  const job = matchingClipExport(payload)
  return job ? { stage: job.stage, progress: job.progress, cancellable: canCancelExport(job) } : null
}

export function cancelSteamClipExport(payload: unknown): boolean {
  const job = matchingClipExport(payload)
  if (!job || !canCancelExport(job)) return false
  job.controller.abort()
  return true
}

export async function exportSteamClip(payload: unknown): Promise<{ fileName: string } | null> {
  const clip = knownClip(payload)
  if (active || exporting) throw new AppError('JOB_RUNNING')
  const current = preview
  const revision = (payload as { revision?: unknown })?.revision
  if (!current || current.id !== clip.id || current.revision !== revision) throw new AppError('CLIP_UNAVAILABLE')
  const range = readRange(payload, clip)

  const controller = new AbortController()
  const { signal } = controller
  const job: ActiveClipExport = { id: clip.id, revision, stage: 'choosing', progress: null, controller }
  exporting = job
  let output: { folder: string; file: string } | undefined
  try {
    const suffix = range ? `_${range.startSeconds}s-${range.endSeconds}s` : ''
    const saved = await dialog.showSaveDialog({
      title: '导出 Steam 视频', defaultPath: join(app.getPath('videos'), `${clip.name}${suffix}.mp4`),
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
    })
    if (saved.canceled || !saved.filePath || signal.aborted) return null

    const name = basename(saved.filePath)
    const fileName = extname(name).toLowerCase() === '.mp4' ? name : `${name}.mp4`
    job.stage = 'converting'
    const directory = await realpath(dirname(saved.filePath))
    const protectedRoots = [
      ...roots().filter(root => root.exists).map(root => root.rootPath),
      ...resolveProtectedRoots(getAppContext().paths), clip.folder.steamRoot ?? clip.folder.path
    ]
    if (customRoot) protectedRoots.push(customProtectionRoot(customRoot))
    for (const root of protectedRoots) {
      const actual = await realpath(root).catch(() => null)
      signal.throwIfAborted()
      if (isInsideRoot(root, directory) || (actual && isInsideRoot(actual, directory))) {
        throw new AppError('LIB_PATH_INVALID')
      }
    }

    const destination = join(directory, fileName)
    if (await lstat(destination).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })) throw new AppError('CLIP_EXPORT_EXISTS')
    signal.throwIfAborted()
    const root = join(app.getPath('userData'), 'steam-clip-previews')
    await prepareCache(root)
    signal.throwIfAborted()
    output = await createClipMp4(clip, root, signal, appMediaTools(), {
      range,
      exportProgress: {
        onProgress: progress => { job.progress = progress },
        onVerifying: () => {
          job.stage = 'verifying'
          job.progress = null
        }
      }
    })
    const expected = await hashFile(output.file, signal)
    signal.throwIfAborted()

    // 从取消检查到进入保存之间没有 await。进入此阶段后，完整性校验必须执行到底。
    job.stage = 'saving'
    await copyFile(output.file, destination, constants.COPYFILE_EXCL)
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
    return { fileName }
  } catch (error) {
    if (signal.aborted) return null
    if (error instanceof AppError) throw error
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'EEXIST') throw new AppError('CLIP_EXPORT_EXISTS')
    if (code === 'ENOSPC') throw new AppError('LIB_DISK_FULL')
    throw new AppError('CLIP_EXPORT_FAILED')
  } finally {
    if (output) await discardClipMp4(output.folder)
    exporting = null
  }
}

export async function resolveClipMedia(kind: 'cover' | 'video', id: string, revision: string | null): Promise<string | null> {
  if (!STEAM_CLIP_ID.test(id)) return null
  const clip = catalog.get(id)
  if (kind === 'video') return clip && preview?.id === id && preview.revision === revision ? preview.file?.file ?? null : null
  return clip?.hasCover ? clipCoverPath(clip) : null
}

export async function resolveClipFragment(
  id: string, revision: string | null, track: number, index: number, signal: AbortSignal
): Promise<string | Uint8Array<ArrayBuffer> | null> {
  const current = preview
  if (!current || current.id !== id || current.revision !== revision) return null
  const compatible = current.compatible
  if (compatible) {
    const window = compatible.segmentSeconds
    const start = (index - 1) * window
    if (signal.aborted || track !== 0 || index < 1 || start >= compatible.session.durationSeconds) return null
    compatible.current?.abort()
    const cached = compatible.recent.get(index)
    if (cached) {
      compatible.recent.delete(index)
      compatible.recent.set(index, cached)
      return cached
    }
    const controller = new AbortController()
    compatible.current = controller
    try {
      const end = Math.min(start + window, compatible.session.durationSeconds)
      const combined = AbortSignal.any([signal, controller.signal, compatible.signal.signal])
      const { bytes, d3d11va } = await createCompatibleClipFragment(
        compatible.session, compatible.cacheRoot, combined, compatible.tools, start, end, compatible.d3d11va
      )
      if (preview !== current || combined.aborted) return null
      compatible.d3d11va = d3d11va
      compatible.recent.set(index, bytes)
      if (compatible.recent.size > COMPATIBLE_CACHE_SIZE) {
        const oldest = compatible.recent.keys().next().value
        if (oldest !== undefined) compatible.recent.delete(oldest)
      }
      return bytes
    } catch {
      return null
    } finally {
      if (compatible.current === controller) compatible.current = undefined
    }
  }
  const file = current.fragments?.tracks[track]?.[index]
  if (!file || !current.fragments) return null
  const path = await clipFragmentPath(current.fragments.directory, file).catch(() => null)
  return preview === current ? path : null
}

export function disposeSteamClips(): void {
  cancelSteamClip()
  if (exporting && exporting.stage !== 'saving') exporting.controller.abort()
  const folder = preview?.file?.folder
  preview?.compatible?.signal.abort()
  preview = null
  if (folder) void discardClipMp4(folder)
}
