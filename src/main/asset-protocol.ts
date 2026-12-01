/**
 * `ssm-asset` 自定义协议：渲染层按 assetId 取图。
 *
 * 渲染层永远拿不到文件系统路径；主进程每次请求都重新查库并做边界校验
 * （词法检查 + realpath 检查），越界一律拒绝（docs/architecture.md §7、§8）。
 */

import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import { AppError } from '@shared/errors'
import { resolveExistingAssetPath, thumbnailPathFor } from '@core/library/asset-paths'
import { findAssetLocation } from '@core/library/queries'
import { previewAbsolutePath, resolvePreviewCacheRoot, type PreviewSize } from '@core/library/previews'
import { chooseImageSource } from '@shared/image-source'
import { readSettings } from '@core/settings/settings-store'
import { getAppContext } from './app-context'
import { notePreviewRequest, requestPreview } from './preview-queue'
import { materializeAsset } from './asset-materialize'
import { resolveClipFragment, resolveClipMedia } from './steam-clip-job'
import { clipVideoResponse } from './clip-media'

export const ASSET_SCHEME = 'ssm-asset'
const ASSET_HOST = 'asset'
const THUMBNAIL_HOST = 'thumb'
/** 查看器底部缩略图带专用的小尺寸通道 */
const MINI_HOST = 'mini'
const ASSET_ID_PATTERN = /^[0-9a-fA-F-]{36}$/

export function assetUrl(assetId: string): string {
  return `${ASSET_SCHEME}://${ASSET_HOST}/${assetId}`
}

export function miniUrl(assetId: string): string {
  return `${ASSET_SCHEME}://${MINI_HOST}/${assetId}`
}

export function thumbnailUrl(assetId: string): string {
  return `${ASSET_SCHEME}://${THUMBNAIL_HOST}/${assetId}`
}


/**
 * 读取本地文件作为响应。
 *
 * 用 `net.fetch(file://…)` 而不是手工拼 ReadableStream：
 * 手工流在被取消（页面重载、懒加载中止）时不会及时释放文件句柄，
 * 累积后会占满该自定义协议的连接，导致后续图片请求永久 pending。
 * net.fetch 自带中止处理、范围请求与内容类型推断。
 */
function fileResponse(filePath: string): Promise<Response> {
  return net.fetch(pathToFileURL(filePath).toString(), { bypassCustomProtocolHandlers: true })
}

/** 必须在 app ready 之前调用，否则 `<img>` 无法使用该协议。 */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ASSET_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
    }
  ])
}

/** `userDataRoot` 用于没有图库时把预览缓存放到用户数据目录。 */
export function registerAssetProtocol(userDataRoot: string): void {
  protocol.handle(ASSET_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'clip-fragment') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
        const match = /^\/([a-f0-9]{64})\/([01])\/(0|[1-9]\d{0,8})$/.exec(url.pathname)
        const file = match && await resolveClipFragment(match[1], url.searchParams.get('v'), Number(match[2]), Number(match[3]), request.signal)
        if (!file) return new Response(null, { status: 404 })
        const response = typeof file === 'string'
          ? await clipVideoResponse(file, request).catch(() => new Response(null, { status: 404 }))
          : new Response(file, { headers: { 'Content-Type': 'video/mp4' } })
        response.headers.set('Access-Control-Allow-Origin', '*')
        response.headers.set('Cache-Control', 'no-store')
        return response
      }
      if (url.hostname === 'clip-cover' || url.hostname === 'clip-video') {
        try {
          const video = url.hostname === 'clip-video'
          const file = await resolveClipMedia(video ? 'video' : 'cover', url.pathname.slice(1), url.searchParams.get('v'))
          if (!file) return new Response(null, { status: 404 })
          return await (video ? clipVideoResponse(file, request) : fileResponse(file))
        } catch {
          return new Response(null, { status: 404 })
        }
      }
      const wantsMini = url.hostname === MINI_HOST
      const wantsThumbnail = url.hostname === THUMBNAIL_HOST || wantsMini
      if (url.hostname !== ASSET_HOST && url.hostname !== THUMBNAIL_HOST && !wantsMini) {
        return new Response(null, { status: 404 })
      }

      const assetId = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (!ASSET_ID_PATTERN.test(assetId)) {
        return new Response(null, { status: 404 })
      }

      const { database } = getAppContext()
      let location = findAssetLocation(database.db, assetId)
      if (!location) {
        // 本机没有这张原图：从备份地址按需取回一次（只下这一张）
        const fetched = await materializeAsset(assetId)
        if (fetched) {
          return await fileResponse(fetched)
        }
        return new Response(null, { status: 404 })
      }

      const settings = readSettings(database.db)
      const previewCacheRoot = resolvePreviewCacheRoot({
        libraryRoot: settings.libraryRoot ?? '',
        userDataRoot
      })

      let originalPath: string
      try {
        originalPath = await resolveExistingAssetPath(location.rootPath, location.relativePath)
      } catch (error) {
        // 索引里有、文件却不在了（删过本地副本）：按需取回后再给
        const fetched = await materializeAsset(assetId)
        if (!fetched) throw error
        originalPath = fetched
      }

      if (wantsThumbnail) {
        const size: PreviewSize = wantsMini ? 'mini' : 'preview'
        // 1) 自建预览：尺寸与体积都优于 Steam 缩略图，且恢复出来的图库也有
        const previewPath = previewAbsolutePath(previewCacheRoot, location.sha256, size)
        if (existsSync(previewPath)) {
          return await fileResponse(previewPath)
        }

        // 记录"用户正在浏览"，队列据此决定让出多少时间
        notePreviewRequest()

        // 2) 按用户偏好决定回退：优先原图（清晰）或先给来源缩略图（省资源）
        const source = chooseImageSource({
          wantsMini,
          hasPreview: false,
          hasSourceThumbnail: location.hasThumbnail,
          preferOriginalImages: settings.preferOriginalImages
        })

        // 无论走哪条回退，都排队补预览，下次请求即可用上
        requestPreview({
          assetId,
          cacheRoot: previewCacheRoot,
          sha256: location.sha256,
          sourceRoot: location.rootPath,
          relativePath: location.relativePath,
          size
        })

        if (source === 'source-thumbnail') {
          try {
            const thumbnailPath = await resolveExistingAssetPath(
              location.rootPath,
              thumbnailPathFor(location.relativePath)
            )
            return await fileResponse(thumbnailPath)
          } catch {
            // 缩略图不可用时回退原图
          }
        }
      }

      return await fileResponse(originalPath)
    } catch (error) {
      if (error instanceof AppError) {
        // 只记录原因类别，不回传路径或堆栈
        console.warn(`[资产请求被拒绝] ${error.code}`)
      } else {
        console.warn('[资产请求失败]', error instanceof Error ? error.message : '未知错误')
      }
      return new Response(null, { status: 404 })
    }
  })
}
