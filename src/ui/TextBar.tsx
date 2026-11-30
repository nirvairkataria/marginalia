import { useEditorState, type Editor } from '@tiptap/react'
import { useEffect, useRef, useState } from 'react'
import { hexToRgba } from '../ink/smartHighlight'

/**
 * Text formatting bar, shown with the text tool: font, size, bold / italic /
 * underline / strikethrough, text colour and highlight colour. Applies to the
 * selection, or to what you type next.
 */

const FONTS: { label: string; value: string }[] = [
  { label: 'Default', value: '' },
  { label: 'Sans serif', value: 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' },
  { label: 'Serif', value: 'Georgia, Cambria, "Times New Roman", serif' },
  { label: 'Monospace', value: 'ui-monospace, Consolas, "Cascadia Mono", Menlo, monospace' },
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

const TEXT_COLORS = ['#1d232b', '#5b6573', '#d0312d', '#e8590c', '#e6a700', '#2f9e44', '#0c8599', '#1f5fbf', '#7048e8', '#c2255c']
const HIGHLIGHTS = ['#ffd400', '#7ee081', '#74c0fc', '#f783ac', '#ffa94d', '#b197fc']
const HL_ALPHA = 0.4

const fontLabel = (v: string) => FONTS.find((f) => f.value === v)?.label ?? v.split(',')[0].replace(/"/g, '')

function Swatches({ colors, onPick, onClear, clearLabel, custom }: { colors: string[]; onPick: (c: string) => void; onClear: () => void; clearLabel: string; custom: string }) {
  return (
    <div className="tx-swatches" onMouseDown={(e) => e.target instanceof HTMLButtonElement && e.preventDefault()}>
      <button className="tx-clear" onClick={onClear}>
        {clearLabel}
      </button>
      <div className="tx-grid">
        {colors.map((c) => (
          <button key={c} className="tx-swatch" style={{ background: c }} title={c} aria-label={c} onClick={() => onPick(c)} />
        ))}
        <label className="tx-swatch tx-custom" title="Custom colour">
          <input type="color" defaultValue={custom} onChange={(e) => onPick(e.target.value)} />
        </label>
      </div>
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
        editable: e.isEditable,
      }
    },
  })
  const [open, setOpenState] = useState<'color' | 'highlight' | null>(null)
  const [popLeft, setPopLeft] = useState(0)
  const setOpen = (which: 'color' | 'highlight' | null, from?: HTMLElement) => {
    if (which && from && rootRef.current) {
      const r = from.getBoundingClientRect()
      setPopLeft(r.left + r.width / 2 - rootRef.current.getBoundingClientRect().left)
    }
    setOpenState(which)
  }
  const [sizeText, setSizeText] = useState('')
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
                colors={TEXT_COLORS}
                custom={s.color || '#1d232b'}
                clearLabel="Automatic"
                onClear={() => (chain().unsetColor().run(), setOpen(null))}
                onPick={(c) => (chain().setColor(c).run(), setOpen(null))}
              />
            </div>
          )}
          {open === 'highlight' && (
            <div className="tx-pop">
              <Swatches
                colors={HIGHLIGHTS}
                custom="#ffd400"
                clearLabel="No highlight"
                onClear={() => (chain().unsetHighlight().run(), setOpen(null))}
                onPick={(c) => (chain().setHighlight({ color: hexToRgba(c, HL_ALPHA) }).run(), setOpen(null))}
              />
            </div>
          )}
      </div>
    </div>
  )
}
