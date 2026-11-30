import { useState } from 'react'
import { paletteOf, setPalette, useSettings, DEFAULT_PALETTES, type PaletteKind } from '../lib/settings'

/**
 * A colour palette with your own presets:
 *  - click a swatch to use it; the rainbow swatch opens the colour picker;
 *  - ＋ saves the current colour (e.g. one just picked) as a preset;
 *  - ✎ shows × on each swatch to delete it (right-click a swatch also deletes it);
 *    "Reset" brings back the default colours.
 * Presets are shared: ink (pens, lasso menu), highlight (highlighters, text
 * highlight) and text colours.
 */
export function ColorPalette({
  kind,
  value,
  onPick,
  shown = (c) => c,
  columns = 7,
}: {
  kind: PaletteKind
  value: string | null
  onPick: (color: string) => void
  /** How a swatch is displayed (e.g. adapted for dark mode) */
  shown?: (c: string) => string
  columns?: number
}) {
  const settings = useSettings()
  const colors = paletteOf(kind, settings)
  const [editing, setEditing] = useState(false)
  const norm = (c: string | null) => (c ?? '').toLowerCase()
  const saved = colors.some((c) => norm(c) === norm(value))
  const canSave = !!value && /^#[0-9a-f]{6}$/i.test(value) && !saved

  const remove = (c: string) => setPalette(kind, colors.filter((x) => x !== c))
  const save = () => canSave && setPalette(kind, [...colors, value!.toLowerCase()])
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div className="cp">
      <div className="cp-grid" style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}>
        {colors.map((c) => (
          <button
            key={c}
            type="button"
            className={`cp-swatch${norm(c) === norm(value) && !editing ? ' active' : ''}${editing ? ' editing' : ''}`}
            style={{ background: shown(c) }}
            title={editing ? `Delete ${c}` : `${c} (right-click to delete)`}
            aria-label={editing ? `Delete colour ${c}` : `Colour ${c}`}
            onMouseDown={keepFocus}
            onClick={() => (editing ? remove(c) : onPick(c))}
            onContextMenu={(e) => {
              e.preventDefault()
              remove(c)
            }}
          >
            {editing && <span className="cp-x">×</span>}
          </button>
        ))}
        {!editing && (
          <label className="cp-swatch cp-custom" title="Pick any colour">
            <input type="color" value={/^#[0-9a-f]{6}$/i.test(value ?? '') ? value! : '#1d232b'} onChange={(e) => onPick(e.target.value)} />
          </label>
        )}
      </div>
      <div className="cp-actions">
        {!editing ? (
          <>
            <button type="button" className="cp-act" disabled={!canSave} onMouseDown={keepFocus} onClick={save} title={canSave ? `Save ${value} as a preset` : 'Pick a new colour with the rainbow swatch, then save it here'}>
              ＋ Save colour
            </button>
            <button type="button" className="cp-act" onMouseDown={keepFocus} onClick={() => setEditing(true)} title="Delete presets">
              ✎ Edit
            </button>
          </>
        ) : (
          <>
            <span className="cp-hint">Tap a colour to delete it</span>
            {settings.palettes?.[kind] && (
              <button type="button" className="cp-act" onMouseDown={keepFocus} onClick={() => setPalette(kind, null)} title={`Back to the ${DEFAULT_PALETTES[kind].length} default colours`}>
                Reset
              </button>
            )}
            <button type="button" className="cp-act cp-done" onMouseDown={keepFocus} onClick={() => setEditing(false)}>
              Done
            </button>
          </>
        )}
      </div>
    </div>
  )
}
