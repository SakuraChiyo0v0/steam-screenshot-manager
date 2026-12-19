import { useEffect, useId, useRef, useState } from 'react'
import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import type { ManagedGameDto } from '@shared/managed-games'
import { call, getApi } from './api'
import { Modal } from './Modal'
import './quick-search.css'

interface Action {
  title: string
  run: () => void
  keywords?: string
  hint?: string
}

export function QuickSearch({ actions, account, onGame }: {
  actions: Action[]
  account: string | null
  onGame: (game: ManagedGameDto) => void
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey ||
          e.key.toLowerCase() !== 'k' || document.querySelector('dialog[open], [role="dialog"]')) return
      e.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return <>
    <button className="nav-item quick-trigger" title="快速前往 (Ctrl+K)" aria-label="快速前往" aria-keyshortcuts="Control+k" onClick={() => setOpen(true)}>
      <MagnifyingGlassIcon size={20} /><span>快速前往</span><small>Ctrl+K</small>
    </button>
    {open && <SearchDialog key={account} actions={actions} account={account} onGame={onGame} close={() => setOpen(false)} />}
  </>
}

function SearchDialog({ actions, account, onGame, close }: {
  actions: Action[]
  account: string | null
  onGame: (game: ManagedGameDto) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [games, setGames] = useState<ManagedGameDto[]>([])
  const [message, setMessage] = useState('正在读取游戏库…')
  const [index, setIndex] = useState(0)
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let active = true
    if (!getApi()) { setMessage('当前无法读取游戏库'); return }
    void call(api => api.listManagedGames({ accountKey: account })).then(catalog => {
      if (!active) return
      setGames(catalog.games)
      setMessage('')
    }).catch(() => { if (active) setMessage('游戏库暂时不可用，仍可打开页面。') })
    return () => { active = false }
  }, [account])

  const term = query.trim().toLowerCase()
  const results = actions.filter(item => (item.title + ' ' + (item.keywords ?? '')).toLowerCase().includes(term))
  for (const game of games) {
    if (results.length >= 40) break
    if (!term || game.name.toLowerCase().includes(term) || game.gameKey.toLowerCase().includes(term) || game.appId?.includes(term)) {
      results.push({ title: game.name, hint: game.assetCount + ' 张截图', run: () => onGame(game) })
    }
  }
  const current = Math.min(index, Math.max(0, results.length - 1))
  useEffect(() => {
    list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [current, query])
  function choose(action?: Action) {
    if (!action) return
    close()
    action.run()
  }
  return <Modal className="quick-dialog" label="快速前往" onClose={close}>
    <div className="quick-body">
      <input autoFocus role="combobox" aria-label="搜索页面或游戏" aria-controls={listId} aria-expanded="true"
        aria-activedescendant={results.length ? listId + current : undefined} placeholder="搜索页面、游戏名称或 App ID"
        value={query} onChange={e => { setQuery(e.target.value); setIndex(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || !results.length) return
          if (e.key === 'Enter') { e.preventDefault(); choose(results[current]) }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((current + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
          }
        }} />
      <div id={listId} ref={list} className="quick-list" role="listbox" aria-label="搜索结果">
        {results.map((item, i) => <div role="option" id={listId + i} key={i} aria-selected={i === current}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(item)}>
          <span>{item.title}</span><small>{item.hint ?? '页面'}</small>
        </div>)}
      </div>
      <footer role="status">{message || (!results.length ? '没有匹配项，试试其他关键词。' : '↑ ↓ 选择　Enter 打开　Esc 关闭')}</footer>
    </div>
  </Modal>
}
