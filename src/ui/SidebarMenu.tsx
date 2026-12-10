/**
 * Small pieces for the notes sidebar: a coloured folder icon and the ⋯ menu
 * used on folder and note rows. The menu is positioned `fixed` so the
 * scrolling note list never clips it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const FOLDER_COLORS: { name: string; value: string }[] = [
  { name: 'Red', value: '#e5484d' },
  { name: 'Orange', value: '#f76b15' },
  { name: 'Amber', value: '#ffb224' },
  { name: 'Green', value: '#30a46c' },
  { name: 'Teal', value: '#12a594' },
  { name: 'Blue', value: '#0090ff' },
  { name: 'Indigo', value: '#3e63dd' },
  { name: 'Purple', value: '#8e4ec6' },
  { name: 'Pink', value: '#d6409f' },
  { name: 'Brown', value: '#a18072' },
]

export function FolderIcon({ color, open }: { color: string | null; open?: boolean }) {
  const c = color ?? 'currentColor'
  return (
    <svg className={`folder-icon${color ? ' colored' : ''}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      {open ? (
        <>
          <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.1l1.4 1.5h5.6c.7 0 1.2.5 1.2 1.2V6H4.2c-.5 0-1 .3-1.1.8L1.5 11.8z" fill={c} opacity={color ? 0.55 : 0.35} />
          <path d="M3.1 6.8c.1-.5.6-.8 1.1-.8h10.3c.5 0 .9.5.7 1l-1.6 5.2c-.2.5-.6.8-1.1.8H2.2c-.5 0-.8-.5-.7-1z" fill={c} opacity={color ? 1 : 0.6} />
        </>
      ) : (
        <>
          <path d="M1.5 4.2c0-.7.5-1.2 1.2-1.2h3.1l1.4 1.5h6.1c.7 0 1.2.5 1.2 1.2v6.6c0 .7-.5 1.2-1.2 1.2H2.7c-.7 0-1.2-.5-1.2-1.2z" fill={c} opacity={color ? 1 : 0.5} />
          {color && <path d="M1.5 6h13" stroke="rgba(255,255,255,.35)" strokeWidth="1" />}
        </>
      )}
    </svg>
  )
}

export type MenuItem =
  | { label: string; icon?: string; danger?: boolean; onClick: () => void }
  | { sep: true }
  | { heading: string; list: { label: string; depth: number; color: string | null; onClick: () => void }[] }
  | { colors: true; value: string | null; onPick: (color: string | null) => void }

export function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !btn.current || !menu.current) return
    const b = btn.current.getBoundingClientRect()
    const m = menu.current.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = Math.max(8, Math.min(b.right - m.width, vw - m.width - 8))
    const below = vh - b.bottom - 8
    const above = b.top - 8
    if (m.height <= below || below >= above) setPos({ left, top: b.bottom + 4, maxHeight: below - 4 })
    else setPos({ left, top: Math.max(8, b.top - 4 - Math.min(m.height, above)), maxHeight: above - 4 })
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e.target instanceof Node && (menu.current?.contains(e.target) || btn.current?.contains(e.target))) return
      setOpen(false)
    }
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    const scroll = (e: Event) => {
      if (e.target instanceof Node && menu.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', scroll)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', scroll)
    }
  }, [open])

  const run = (fn: () => void) => () => {
    setOpen(false)
    setPos(null)
    fn()
  }

  return (
    <>
      <button
        ref={btn}
        className={`row-menu-btn${open ? ' active' : ''}`}
        title="More"
        aria-label={`${label}: more actions`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setPos(null)
          setOpen((o) => !o)
        }}
      >
        ⋯
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className="row-menu"
            role="menu"
            aria-label={label}
            style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight } : { left: -9999, top: 0 }}
          >
            {items.map((it, i) => {
              if ('sep' in it) return <hr key={i} />
              if ('colors' in it)
                return (
                  <div key={i} className="row-menu-colors" role="group" aria-label="Folder colour">
                    <button className={`swatch none${it.value ? '' : ' on'}`} title="No colour" aria-label="No colour" onClick={run(() => it.onPick(null))} />
                    {FOLDER_COLORS.map((c) => (
                      <button
                        key={c.value}
                        className={`swatch${it.value === c.value ? ' on' : ''}`}
                        style={{ background: c.value }}
                        title={c.name}
                        aria-label={c.name}
                        aria-pressed={it.value === c.value}
                        onClick={run(() => it.onPick(c.value))}
                      />
                    ))}
                  </div>
                )
              if ('heading' in it)
                return it.list.length ? (
                  <div key={i} className="row-menu-group">
                    <div className="row-menu-heading">{it.heading}</div>
                    <div className="row-menu-list">
                      {it.list.map((t, j) => (
                        <button key={j} role="menuitem" style={{ paddingLeft: 10 + t.depth * 12 }} onClick={run(t.onClick)}>
                          <FolderIcon color={t.color} />
                          <span>{t.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null
              return (
                <button key={i} role="menuitem" className={it.danger ? 'danger' : undefined} onClick={run(it.onClick)}>
                  <span className="row-menu-icon" aria-hidden>
                    {it.icon}
                  </span>
                  {it.label}
                </button>
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}
