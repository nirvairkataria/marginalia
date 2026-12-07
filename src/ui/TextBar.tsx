import { useEditorState, type Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import { hexToRgba } from '../ink/smartHighlight'
import { ColorPalette } from './ColorPalette'
import { SECTION_PREFIX, sectionsOf } from '../editor/sections'
import { numberedEquations } from '../editor/eqNumbers'

/**
 * Text formatting bar, shown with the text tool: font, size, bold / italic /
 * underline / strikethrough, text colour and highlight colour. Applies to the
 * selection, or to what you type next.
 */

const FONTS: { label: string; value: string }[] = [
  { label: 'Default', value: '' },
  { label: 'Sans serif', value: 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' },
  { label: 'Serif', value: 'Gelasio, Georgia, serif' },
  { label: 'Monospace', value: '"Cascadia Code", ui-monospace, Consolas, monospace' },
  { label: 'Arial', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Calibri', value: 'Calibri, Carlito, sans-serif' },
  { label: 'Cambria', value: 'Cambria, Caladea, serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif' },
  { label: 'Verdana', value: 'Verdana, Geneva, sans-serif' },
  { label: 'Trebuchet MS', value: '"Trebuchet MS", sans-serif' },
  { label: 'Courier New', value: '"Courier New", Courier, monospace' },
  { label: 'Comic Sans MS', value: '"Comic Sans MS", "Comic Neue", cursive' },
]

const SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 40, 48, 64]

const HL_ALPHA = 0.4

const fontLabel = (v: string) => FONTS.find((f) => f.value === v)?.label ?? v.split(',')[0].replace(/"/g, '')

function Swatches({ kind, value, onPick, onClear, clearLabel }: { kind: 'text' | 'highlight'; value: string | null; onPick: (c: string) => void; onClear: () => void; clearLabel: string }) {
  return (
    <div className="tx-swatches">
      <button className="tx-clear" onMouseDown={(e) => e.preventDefault()} onClick={onClear}>
        {clearLabel}
      </button>
      <ColorPalette kind={kind} value={value} onPick={onPick} columns={6} />
    </div>
  )
}

export function TextBar({ editor, position }: { editor: Editor; position: string }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const ts = e.getAttributes('textStyle') as { fontFamily?: string; fontSize?: string; color?: string }
      return {
        font: ts.fontFamily ?? '',
        size: ts.fontSize ? parseFloat(ts.fontSize) : null,
        color: ts.color ?? '',
        highlight: (e.getAttributes('highlight') as { color?: string }).color ?? (e.isActive('highlight') ? '#ffd400' : ''),
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        link: (e.getAttributes('link') as { href?: string }).href ?? '',
        editable: e.isEditable,
      }
    },
  })
  const [open, setOpenState] = useState<'color' | 'highlight' | 'section' | null>(null)
  const [popLeft, setPopLeft] = useState(0)
  const setOpen = (which: 'color' | 'highlight' | 'section' | null, from?: HTMLElement) => {
    if (which && from && rootRef.current) {
      const r = from.getBoundingClientRect()
      setPopLeft(r.left + r.width / 2 - rootRef.current.getBoundingClientRect().left)
    }
    setOpenState(which)
  }
  const [sizeText, setSizeText] = useState('')
  // Highlights are stored translucent (rgba); remember the solid colour picked, for saving it as a preset.
  const [hlHex, setHlHex] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => setSizeText(s.size ? String(s.size) : ''), [s.size])
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => !rootRef.current?.contains(e.target as Node) && setOpen(null)
    window.addEventListener('pointerdown', close, true)
    return () => window.removeEventListener('pointerdown', close, true)
  }, [open])

  if (!s.editable) return null
  const chain = () => editor.chain().focus()
  const applySize = (raw: string) => {
    const n = Number(raw.replace(',', '.'))
    if (!raw.trim()) chain().unsetFontSize().run()
    else if (Number.isFinite(n) && n > 0) chain().setFontSize(`${Math.min(200, Math.max(4, n))}px`).run()
  }
  const noSteal = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div ref={rootRef} className={`text-bar pos-${position}`} role="toolbar" aria-label="Text formatting">
      <div className="tb-row tx-row">
        <select
          className="tx-font"
          value={FONTS.some((f) => f.value === s.font) ? s.font : '__custom'}
          title="Font"
          aria-label="Font"
          onChange={(e) => {
            const v = e.target.value
            if (v === '__other') {
              const name = window.prompt('Font name (any font installed on this device):', s.font ? fontLabel(s.font) : '')
              if (name?.trim()) chain().setFontFamily(`"${name.trim().replace(/"/g, '')}", sans-serif`).run()
              else editor.commands.focus()
            } else if (!v) chain().unsetFontFamily().run()
            else chain().setFontFamily(v).run()
          }}
        >
          {FONTS.map((f) => (
            <option key={f.label} value={f.value} style={{ fontFamily: f.value || undefined }}>
              {f.label}
            </option>
          ))}
          {!FONTS.some((f) => f.value === s.font) && <option value="__custom">{fontLabel(s.font)}</option>}
          <option value="__other">Other font…</option>
        </select>

        <input
          className="tx-size"
          list="tx-sizes"
          inputMode="decimal"
          placeholder="Size"
          title="Font size (px). Empty = default"
          aria-label="Font size"
          value={sizeText}
          onChange={(e) => {
            setSizeText(e.target.value)
            // Picking from the list applies straight away; typing (e.g. "12.5") applies on Enter / leaving the box,
            // so the editor doesn't take the focus back halfway through a number.
            const kind = (e.nativeEvent as InputEvent).inputType
            if ((!kind || kind === 'insertReplacementText') && SIZES.includes(Number(e.target.value))) applySize(e.target.value)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') {
              e.preventDefault()
              applySize(sizeText)
            }
          }}
          onBlur={() => sizeText !== (s.size ? String(s.size) : '') && applySize(sizeText)}
        />
        <datalist id="tx-sizes">
          {SIZES.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>

        <span className="tb-sep" />
        <button className={`tb-btn tx-btn${s.bold ? ' active' : ''}`} title="Bold (Ctrl+B)" aria-pressed={s.bold} onMouseDown={noSteal} onClick={() => chain().toggleBold().run()}>
          <b>B</b>
        </button>
        <button className={`tb-btn tx-btn${s.italic ? ' active' : ''}`} title="Italic (Ctrl+I)" aria-pressed={s.italic} onMouseDown={noSteal} onClick={() => chain().toggleItalic().run()}>
          <i>I</i>
        </button>
        <button className={`tb-btn tx-btn${s.underline ? ' active' : ''}`} title="Underline (Ctrl+U)" aria-pressed={s.underline} onMouseDown={noSteal} onClick={() => chain().toggleUnderline().run()}>
          <u>U</u>
        </button>
        <button className={`tb-btn tx-btn${s.strike ? ' active' : ''}`} title="Strikethrough" aria-pressed={s.strike} onMouseDown={noSteal} onClick={() => chain().toggleStrike().run()}>
          <s>S</s>
        </button>
        <span className="tb-sep" />

        <div className="tx-pick">
          <button className={`tb-btn tx-btn${open === 'color' ? ' active' : ''}`} title="Text colour" aria-haspopup="true" onMouseDown={noSteal} onClick={(e) => setOpen(open === 'color' ? null : 'color', e.currentTarget)}>
            <span className="tx-a">A</span>
            <span className="tx-bar" style={{ background: s.color || 'var(--ink)' }} />
          </button>
        </div>
        <div className="tx-pick">
          <button className={`tb-btn tx-btn${open === 'highlight' ? ' active' : ''}`} title="Highlight colour" aria-haspopup="true" onMouseDown={noSteal} onClick={(e) => setOpen(open === 'highlight' ? null : 'highlight', e.currentTarget)}>
            <svg viewBox="0 0 20 20" className="tx-marker" aria-hidden>
              <path d="M12.5 3.5l4 4-7.5 7.5H5v-4z" />
            </svg>
            <span className="tx-bar" style={{ background: s.highlight || 'transparent', outline: s.highlight ? 'none' : '1px dashed var(--rule)' }} />
          </button>
        </div>
        <button
          className={`tb-btn tx-btn${open === 'section' || s.link.startsWith(SECTION_PREFIX) ? ' active' : ''}`}
          title="Link to a section, or refer to a numbered equation"
          aria-haspopup="true"
          onMouseDown={noSteal}
          onClick={(e) => setOpen(open === 'section' ? null : 'section', e.currentTarget)}
        >
          §
        </button>
        <button className="tb-btn tx-btn" title="Clear formatting" onMouseDown={noSteal} onClick={() => chain().unsetAllMarks().run()}>
          <svg viewBox="0 0 20 20" aria-hidden className="tx-marker">
            <path d="M5 5h10M10 5l-2 10M4 16l12-12" />
          </svg>
        </button>
      </div>
      {/* Outside the row, which clips overflow (it scrolls on narrow screens). */}
      <div className="tx-pop-anchor" style={{ left: popLeft }}>
          {open === 'color' && (
            <div className="tx-pop">
              <Swatches
                kind="text"
                value={s.color || null}
                clearLabel="Automatic"
                onClear={() => (chain().unsetColor().run(), setOpen(null))}
                onPick={(c) => chain().setColor(c).run()}
              />
            </div>
          )}
          {open === 'section' && (
            <div className="tx-pop tx-sections">
              <strong>Link to a section</strong>
              <small>{editor.state.selection.empty ? 'Inserts the heading’s name, linked to it' : 'Links the selected text to the heading'}</small>
              {(() => {
                const sections = sectionsOf(editor.state.doc).filter((x) => x.bid && x.node.textContent.trim())
                if (!sections.length) return <p className="tx-none">Add a heading first (type ## and a title).</p>
                return sections.map((x) => (
                  <button
                    key={x.bid}
                    className={`tx-section l${x.level}${s.link === SECTION_PREFIX + x.bid ? ' active' : ''}`}
                    onMouseDown={noSteal}
                    onClick={() => {
                      const href = SECTION_PREFIX + x.bid
                      if (editor.state.selection.empty) {
                        chain()
                          .insertContent({ type: 'text', text: x.node.textContent.trim(), marks: [{ type: 'link', attrs: { href } }] })
                          .unsetMark('link')
                          .run()
                      } else chain().extendMarkRange('link').setLink({ href }).run()
                      setOpen(null)
                    }}
                  >
                    {x.node.textContent.trim()}
                  </button>
                ))
              })()}
              {(() => {
                const eqs = numberedEquations(editor.state.doc)
                return (
                  <>
                    <strong className="tx-sections-head">Refer to an equation</strong>
                    {eqs.length ? (
                      eqs.map((q) => (
                        <button
                          key={q.bid}
                          className="tx-section eq"
                          title="Inserts its number, which stays right when equations move"
                          onMouseDown={noSteal}
                          onClick={() => {
                            chain().insertContent({ type: 'eqRef', attrs: { target: q.bid } }).run()
                            setOpen(null)
                          }}
                        >
                          <span className="tx-eqn">({q.n})</span> <code>{q.latex.length > 38 ? q.latex.slice(0, 36) + '…' : q.latex}</code>
                        </button>
                      ))
                    ) : (
                      <p className="tx-none">Number an equation first (in its editor: # Number).</p>
                    )}
                  </>
                )
              })()}
              {s.link && (
                <button className="tx-section unlink" onMouseDown={noSteal} onClick={() => (chain().extendMarkRange('link').unsetLink().run(), setOpen(null))}>
                  Remove link
                </button>
              )}
            </div>
          )}
          {open === 'highlight' && (
            <div className="tx-pop">
              <Swatches
                kind="highlight"
                value={hlHex}
                clearLabel="No highlight"
                onClear={() => (chain().unsetHighlight().run(), setOpen(null))}
                onPick={(c) => {
                  setHlHex(c)
                  chain().setHighlight({ color: hexToRgba(c, HL_ALPHA) }).run()
                }}
              />
            </div>
          )}
      </div>
    </div>
  )
}
