import { useState } from 'react'
import { ArrowClockwiseIcon, WarningCircleIcon, XIcon } from '@phosphor-icons/react'
import { withRetryToken } from '@shared/gallery-view'
import { Modal } from './Modal'
import type { ViewerItem } from './view-model'
import './gallery-compare.css'

function CompareImage({ shot }: { shot: ViewerItem }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  return (
    <figure className="gallery-compare-item">
      <div className="gallery-compare-image">
        {failed ? (
          <div className="gallery-compare-error" role="status">
            <WarningCircleIcon size={26} aria-hidden />
            <p>截图暂时无法读取</p>
            <button onClick={() => {
              setAttempt(value => value + 1)
              setFailed(false)
            }}><ArrowClockwiseIcon size={16} aria-hidden /> 重试</button>
          </div>
        ) : (
          <img src={withRetryToken(shot.src, attempt)} alt={shot.title} draggable={false}
            onError={() => setFailed(true)} />
        )}
      </div>
      <figcaption>
        <strong>{shot.title}</strong>
        <span>{shot.gameName} · {shot.date}</span>
      </figcaption>
    </figure>
  )
}

export function GalleryCompare({ shots, onClose }: {
  shots: readonly [ViewerItem, ViewerItem]
  onClose: () => void
}) {
  return (
    <Modal label="对比截图" className="gallery-compare" onClose={onClose}>
      <header className="gallery-compare-header">
        <h2>对比截图</h2>
        <button className="icon-button" aria-label="关闭对比" onClick={onClose}><XIcon size={19} /></button>
      </header>
      <div className="gallery-compare-grid">
        {shots.map(shot => <CompareImage key={shot.id} shot={shot} />)}
      </div>
    </Modal>
  )
}
