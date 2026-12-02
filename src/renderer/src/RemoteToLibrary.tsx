import { useState } from 'react'
import type { RemoteCatalogDto, RemoteTargetDto } from '@shared/types'
import { call } from './api'
import { formatBytes } from './view-model'

export function RemoteToLibrary({ targets, disabled, onDone }: {
  targets: readonly RemoteTargetDto[]
  disabled: boolean
  onDone: () => void
}) {
  const [choice, setChoice] = useState('')
  const [result, setResult] = useState<RemoteCatalogDto | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const remoteId = targets.find((target) => target.remoteId === choice)?.remoteId
    ?? targets.find((target) => target.connected)?.remoteId
    ?? targets[0]?.remoteId
  const catalog = result?.remoteId === remoteId ? result : null
  const games = catalog?.games.filter((game) => game.assets > game.alreadyLocal) ?? []

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setMessage('')
    try {
      await work()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const locked = disabled || busy

  return (
    <section className="settings-card direction-card">
      <div className="section-heading">
        <div>
          <h2>从备份取回</h2>
          <p>按相册把缺少的原图取回本机图库。</p>
        </div>
      </div>
      <div className="form-footer">
        <select aria-label="备份地址" value={remoteId ?? ''} disabled={busy} onChange={(event) => {
          setChoice(event.target.value)
          setSelected([])
          setResult(null)
          setMessage('')
        }}>
          {targets.map((target) => <option key={target.remoteId} value={target.remoteId}>{target.baseUrl}</option>)}
        </select>
        <button disabled={locked || !remoteId} onClick={() => {
          if (!remoteId) return
          void run(async () => {
            setResult(null)
            setSelected([])
            setResult(await call((api) => api.scanRemoteCatalog({ remoteId })))
          })
        }}>核对缺图</button>
      </div>
      {Boolean(catalog?.invalidRecords) && <p className="panel-note">有 {catalog?.invalidRecords} 份备份记录不可读。</p>}
      {catalog && (games.length === 0 ? <p className="panel-note">这个备份地址没有缺图。</p> : (
        <>
          <div className="toggle-list steam-restore-game-list">
            {games.map((game) => (
              <label className="toggle-row" key={game.gameKey}>
                <input type="checkbox" disabled={locked} checked={selected.includes(game.gameKey)}
                  onChange={(event) => setSelected(event.target.checked
                    ? [...selected, game.gameKey] : selected.filter((key) => key !== game.gameKey))} />
                <span>{game.gameName} · 缺 {game.assets - game.alreadyLocal} 张 · {formatBytes(game.missingBytes)}</span>
              </label>
            ))}
          </div>
          <div className="form-footer">
            <button type="button" disabled={locked} onClick={() => setSelected(games.map((game) => game.gameKey))}>全选</button>
            <button className="primary" disabled={locked || selected.length === 0} onClick={() => {
              void run(async () => {
                const restored = await call((api) => api.startRestore({ remoteId: catalog.remoteId, gameKeys: selected }))
                setResult(null)
                setSelected([])
                onDone()
                setMessage(`已取回 ${restored.restored} 张，失败 ${restored.failed} 张${restored.cancelled ? '，已停止' : ''}。`)
              })
            }}>取回所选相册</button>
          </div>
        </>
      ))}
      {busy && <button onClick={() => void call((api) => api.cancelRestore()).catch(() => {})}>停止</button>}
      {message && <p className="panel-note" role="status">{message}</p>}
    </section>
  )
}
