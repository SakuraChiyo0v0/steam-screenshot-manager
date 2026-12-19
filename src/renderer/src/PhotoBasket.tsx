import { useState } from 'react'
import { BasketIcon, XIcon, ArrowCounterClockwiseIcon, DownloadSimpleIcon } from '@phosphor-icons/react'
import { Modal } from './Modal'
import { Viewer } from './Viewer'
import { removePhoto, type Basket } from './photoSelection'
import { formatBytes } from './view-model'
import './photo-basket.css'

export function PhotoBasket({ basket, onChange, onClose, onExport, exporting, result, previewVersions }: {
  basket: Basket
  onChange: (next: Basket) => void
  onClose: () => void
  onExport: () => void
  exporting: boolean
  result: string
  previewVersions: Readonly<Record<string, number>>
}) {
  const [undo, setUndo] = useState<Basket | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const items = [...basket.values()]
  const games = new Set(items.map(item => item.gameName)).size
  const bytes = items.reduce((total, item) => total + item.bytes, 0)
  const update = (next: Basket) => {
    setUndo(basket)
    onChange(next)
  }

  return (
    <Modal className="photo-basket" label="选片篮" onClose={onClose}>
      <header>
        <BasketIcon size={26} />
        <h2>选片篮</h2>
        {basket.size > 0 && <span className="muted">{basket.size} 张 · {games} 个相册 · {formatBytes(bytes)}</span>}
        <button className="icon-button" aria-label="关闭选片篮" onClick={onClose}><XIcon size={20} /></button>
      </header>
      {basket.size ? (
        <div className="basket-grid">
          {items.map(item => (
            <div key={item.id} className="basket-card">
              <button className="basket-preview" title={item.filename} aria-label={`查看 ${item.gameName} ${item.title}`} onClick={() => setPreview(item.id)}>
                <img src={item.thumbSrc} alt="" loading="lazy" />
                <strong>{item.gameName}</strong>
                <span>{item.date}</span>
              </button>
              <button className="icon-button" aria-label={`移除 ${item.title}`} title="从选片篮移除" disabled={exporting}
                onClick={() => update(removePhoto(basket, item.id))}><XIcon size={16} /></button>
            </div>
          ))}
        </div>
      ) : (
        <div className="basket-empty">
          <BasketIcon size={42} weight="light" />
          <strong>还没有选片</strong>
          <p>在不同游戏里多选截图，或在大图查看器里点「加入选片篮」。</p>
          <button onClick={onClose}>继续浏览</button>
        </div>
      )}
      <footer>
        <div role="status">{result || '选片仅在本次运行中保留，移除或清空不会删除原图。'}</div>
        {undo && <button disabled={exporting} onClick={() => { onChange(undo); setUndo(null) }}>
          <ArrowCounterClockwiseIcon size={16} />撤销</button>}
        <button disabled={!basket.size || exporting} onClick={() => update(new Map())}>清空</button>
        <button className="primary" disabled={!basket.size || exporting} onClick={onExport}>
          <DownloadSimpleIcon size={17} />{exporting ? '导出中…' : `导出 ${basket.size} 张`}
        </button>
      </footer>
      {preview && <Viewer items={items} initialId={preview} previewVersions={previewVersions}
        canLoadMore={false} loadingMore={false} loadMoreError={null} onLoadMore={async () => {}}
        onLocalCopy={() => {}} onClose={() => setPreview(null)} />}
    </Modal>
  )
}
