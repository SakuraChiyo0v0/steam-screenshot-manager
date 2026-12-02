import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowLeftIcon,
  CaretLeftIcon,
  CaretRightIcon,
  InfoIcon,
  DownloadSimpleIcon,
  CopyIcon,
  ArrowsOutSimpleIcon,
  WarningCircleIcon,
  ArrowClockwiseIcon
} from '@phosphor-icons/react'
import {
  IMAGE_FAILURE_KEYS,
  isAssetUnavailable,
  withFailedImage,
  withRetryToken,
  withoutFailedImage
} from '@shared/gallery-view'
import { call } from './api'
import { Modal } from './Modal'
import type { ViewerItem } from './view-model'

/**
 * 大图查看器。
 *
 * 失败状态按「原图」与「缩略图」分别记录（IMAGE_FAILURE_KEYS）：
 * 缩略图损坏只影响底部缩略图带（回退到原图，再不行才显示警告图标），
 * 绝不据此关闭已经正常显示的主图。失败集合按 key 记录，切图不会沿用上一张的错误。
 */
/** 缩略图带只渲染当前项附近这么多张：几千张时逐个渲染会占用大量 DOM 与图片内存。 */
const FILMSTRIP_WINDOW = 30

export function Viewer({
  items,
  previewVersions,
  initialId,
  canLoadMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
  onLocalCopy,
  onClose
}: {
  items: ViewerItem[]
  previewVersions: Readonly<Record<string, number>>
  initialId: string
  canLoadMore: boolean
  loadingMore: boolean
  loadMoreError: string | null
  onLoadMore: () => Promise<void>
  onLocalCopy: (assetId: string) => void
  onClose: () => void
}) {
  const [activeId, setActiveId] = useState(initialId)
  const pendingNext = useRef<string | null>(null)
  const index = useMemo(() => Math.max(0, items.findIndex((item) => item.id === activeId)), [items, activeId])
  const filmstripStart = Math.max(0, index - FILMSTRIP_WINDOW)
  const filmstripEnd = Math.min(items.length, index + FILMSTRIP_WINDOW + 1)
  const [details, setDetails] = useState(false)
  const [actualSize, setActualSize] = useState(false)
  const [notice, setNotice] = useState('')
  const [loadedOriginal, setLoadedOriginal] = useState<string | null>(null)
  const [copying, setCopying] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const [attempts, setAttempts] = useState<Record<string, number>>({})
  const activeThumb = useRef<HTMLButtonElement>(null)
  const shot = items[index]!

  const originalKey = IMAGE_FAILURE_KEYS.original(shot.id)
  const originalFailed = failed.has(originalKey)
  const unavailable = isAssetUnavailable(shot.available || shot.backedUp, originalFailed)
  const attempt = attempts[originalKey] ?? 0

  useEffect(() => {
    activeThumb.current?.scrollIntoView({
      block: 'nearest',
      inline: 'center',
      behavior: 'smooth'
    })
  }, [index])

  const go = useCallback((next: number) => {
    if (next < 0) return
    if (next >= items.length) {
      if (canLoadMore) {
        pendingNext.current = items[index]!.id
        void onLoadMore()
      }
      return
    }
    pendingNext.current = null
    setActiveId(items[next]!.id)
    setActualSize(false)
    setNotice('')
  }, [canLoadMore, index, items, onLoadMore])

  useEffect(() => {
    if (pendingNext.current === items[index]?.id && index + 1 < items.length) go(index + 1)
  }, [go, index, items])

  useEffect(() => {
    if (canLoadMore && !loadingMore && !loadMoreError && index >= items.length - 6) void onLoadMore()
  }, [canLoadMore, loadingMore, loadMoreError, index, items.length, onLoadMore])

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        /INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement).tagName)
      )
        return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        go(index + (event.key === 'ArrowRight' ? 1 : -1))
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [go, index])

  const markFailed = (key: string) => {
    setFailed((current) => withFailedImage(current, key))
  }

  /** 真实导出：选择目录后导出这一张，导出后会校验写入文件的指纹。 */
  const exportCurrent = async () => {
    setExporting(true)
    setNotice('')
    try {
      const dir = await call((api) => api.pickExportDir())
      if (!dir.targetDir) {
        setNotice('已取消选择导出目录。')
        return
      }
      const summary = await call((api) =>
        api.startExport({ targetDir: dir.targetDir!, layout: 'game-year', assetIds: [shot.id] })
      )
      if (summary.written > 0) {
        setNotice(`已导出 1 张到 ${summary.targetDir}`)
      } else if (summary.skipped > 0) {
        setNotice('目标目录已有相同文件，未重复写入。')
      } else {
        setNotice(summary.failed > 0 ? '导出失败，详见同步中心的任务说明。' : '没有可导出的内容。')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setExporting(false)
    }
  }

  const copyCurrent = async () => {
    setCopying(true)
    setNotice('')
    try {
      const png = (async () => {
        const response = await fetch(withRetryToken(shot.src, attempt))
        if (!response.ok) throw new Error('图片无法读出')
        const image = await createImageBitmap(await response.blob())
        try {
          const canvas = new OffscreenCanvas(image.width, image.height)
          const context = canvas.getContext('2d')
          if (!context) throw new Error('图片无法转换')
          context.drawImage(image, 0, 0)
          return await canvas.convertToBlob({ type: 'image/png' })
        } finally {
          image.close()
        }
      })()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
      setNotice('图片已复制。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setCopying(false)
    }
  }

  const retry = (key: string) => {
    setFailed((current) => withoutFailedImage(current, key))
    setAttempts((current) => ({ ...current, [key]: (current[key] ?? 0) + 1 }))
    setNotice('已重新请求图片。')
  }

  return (
    <Modal label="截图查看器" onClose={onClose} className="viewer-dialog">
      <div className="viewer-shell">
        <header className="viewer-header">
          <button className="icon-button" aria-label="关闭查看器" onClick={onClose}>
            <ArrowLeftIcon size={22} />
          </button>
          <div className="viewer-heading">
            <strong>{shot.title}</strong>
            <span>{shot.gameName}</span>
          </div>
          <div className="viewer-tools">
            <button
              className={actualSize ? 'selected' : ''}
              aria-label={actualSize ? '适应窗口' : '原始大小'}
              disabled={unavailable}
              onClick={() => setActualSize(!actualSize)}
            >
              <ArrowsOutSimpleIcon size={18} />
              <span>{actualSize ? '适应窗口' : '原始大小'}</span>
            </button>
            <button
              className="icon-button"
              aria-label="图片信息"
              aria-pressed={details}
              onClick={() => setDetails(!details)}
            >
              <InfoIcon size={22} />
            </button>
            <button aria-label="复制图片" disabled={copying || unavailable} onClick={() => void copyCurrent()}>
              <CopyIcon size={18} />
              <span>{copying ? '复制中…' : '复制图片'}</span>
            </button>
            <button aria-label="导出原图" disabled={exporting || (!shot.available && loadedOriginal !== shot.id) || (unavailable && !shot.archived)} onClick={() => void exportCurrent()}>
              <DownloadSimpleIcon size={18} />
              <span>{exporting ? '导出中…' : '导出'}</span>
            </button>
          </div>
        </header>
        <div className={`viewer-body ${details ? 'with-details' : ''}`}>
          <div className="image-stage">
            <div className={`image-viewport ${actualSize ? 'actual-size' : ''}`}>
              {unavailable ? (
                <div className="image-unavailable">
                  <WarningCircleIcon size={42} weight="light" />
                  <h2>原图当前不可用</h2>
                  <p>
                    {originalFailed
                      ? '图片请求失败：文件可能已被移走、来源不可访问，或文件已损坏。索引状态显示为可用，但实际读取失败。'
                      : '这条索引对应的来源文件不存在或已不可访问。'}
                  </p>
                  {originalFailed ? (
                    <button onClick={() => retry(originalKey)}>
                      <ArrowClockwiseIcon size={16} />
                      重新加载
                    </button>
                  ) : null}
                </div>
              ) : (
                <img
                  key={originalKey}
                  src={withRetryToken(shot.src, attempt)}
                  alt={shot.title}
                  draggable={false}
                  onLoad={() => {
                    setLoadedOriginal(shot.id)
                    if (!shot.available) onLocalCopy(shot.id)
                  }}
                  onError={() => markFailed(originalKey)}
                />
              )}
            </div>
            <button
              className="image-arrow previous"
              disabled={index === 0}
              aria-label="上一张"
              onClick={() => go(index - 1)}
            >
              <CaretLeftIcon size={26} />
            </button>
            <button
              className="image-arrow next"
              disabled={index === items.length - 1 && !canLoadMore}
              aria-label="下一张"
              onClick={() => go(index + 1)}
            >
              <CaretRightIcon size={26} />
            </button>
          </div>
          {details && (
            <aside className="image-details">
              <p className="eyebrow">图片信息</p>
              <h2>{shot.title}</h2>
              <dl>
                <dt>所属游戏</dt>
                <dd>{shot.gameName}</dd>
                <dt>拍摄时间</dt>
                <dd>{shot.date}</dd>
                <dt>时间来源</dt>
                <dd>{shot.dateSource}</dd>
                <dt>原文件名</dt>
                <dd className="mono">{shot.filename}</dd>
                <dt>尺寸</dt>
                <dd>{shot.width && shot.height ? `${shot.width} × ${shot.height}` : '未知'}</dd>
                <dt>大小</dt>
                <dd>{shot.bytesLabel}</dd>
                <dt>来源文件</dt>
                <dd>
                  {unavailable
                    ? originalFailed
                      ? '索引显示存在，但实际读取失败'
                      : '缺失'
                    : '存在'}
                </dd>
                <dt>本机副本</dt>
                <dd>{shot.archived ? '已缓存原图' : '尚未缓存'}</dd>
                <dt>备份状态</dt>
                <dd>{shot.backedUp ? '已备份到远端' : '尚未备份到远端'}</dd>
              </dl>
            </aside>
          )}
        </div>
        <footer className="filmstrip-footer">
          <div className="filmstrip-caption">
            {notice && <span role="status">{notice}</span>}
            {loadingMore && <span role="status">正在加载更多图片…</span>}
            {loadMoreError && <button onClick={() => void onLoadMore()}>重试加载</button>}
            <span aria-live="polite">
              {index + 1} <span className="muted">/ {items.length}</span>
            </span>
            <span className="muted">方向键切换 · Esc 返回</span>
          </div>
          <div className="filmstrip">
            {filmstripStart > 0 && (
              <span className="filmstrip-spacer" style={{ '--placeholder-count': filmstripStart } as CSSProperties} aria-hidden="true" />
            )}
            {items.slice(filmstripStart, filmstripEnd).map((item, offset) => {
              const i = filmstripStart + offset
              const thumbKey = IMAGE_FAILURE_KEYS.thumbnail(item.id)
              const itemOriginalKey = IMAGE_FAILURE_KEYS.original(item.id)
              const previewVersion = previewVersions[thumbKey] ?? 0
              const thumbVersionKey = `${thumbKey}:${previewVersion}`
              const thumbFailed = failed.has(thumbVersionKey)
              const itemOriginalFailed = failed.has(itemOriginalKey)
              // 缩略图坏了先回退原图；只有缩略图与原图都不可用时才显示警告图标
              // 缩略图带用的是 200px 迷你图，避免几十张 800px 纹理常驻显存
              const source = !item.available ? null : thumbFailed ? (itemOriginalFailed ? null : item.src) : item.miniSrc
              const sourceKey = thumbFailed ? itemOriginalKey : thumbVersionKey
              const sourceVersion = thumbFailed ? attempts[sourceKey] ?? 0 : previewVersion
              return (
                <button
                  ref={i === index ? activeThumb : null}
                  key={item.id}
                  className={i === index ? 'active' : ''}
                  aria-label={`查看 ${item.title}${thumbFailed ? '（缩略图不可用）' : ''}`}
                  aria-pressed={i === index}
                  onClick={() => go(i)}
                >
                  {source ? (
                    <img
                      src={withRetryToken(source, sourceVersion)}
                      alt=""
                      draggable={false}
                      onError={() => markFailed(sourceKey)}
                    />
                  ) : (
                    <WarningCircleIcon size={18} />
                  )}
                  <span>{i + 1}</span>
                </button>
              )
            })}
            {filmstripEnd < items.length && (
              <span className="filmstrip-spacer" style={{ '--placeholder-count': items.length - filmstripEnd } as CSSProperties} aria-hidden="true" />
            )}
          </div>
        </footer>
      </div>
    </Modal>
  )
}
