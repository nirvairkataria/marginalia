import { useEditorState, type Editor } from '@tiptap/react'
import katex from 'katex'
import { numberedEquations } from '../editor/eqNumbers'
import { goToSection, isFolded, sectionsOf, toggleFold } from '../editor/sections'

/**
 * Outline: the note's headings (indented by level) with their numbered
 * equations. Click to jump there; ▾ / ▸ folds a section (on this device only).
 */
export function OutlinePanel({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const items = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const doc = e.state.doc
      const eqs = numberedEquations(doc)
      const sections = sectionsOf(doc).filter((s) => s.bid)
      const rows: { kind: 'heading' | 'eq'; bid: string; text: string; level: number; folded?: boolean; n?: number }[] = []
      let ei = 0
      // Equations before the first heading
      const firstPos = sections[0]?.pos ?? Infinity
      while (ei < eqs.length && eqs[ei].pos < firstPos) rows.push({ kind: 'eq', bid: eqs[ei].bid, text: eqs[ei].latex, level: 1, n: eqs[ei++].n })
      sections.forEach((s, i) => {
        rows.push({ kind: 'heading', bid: s.bid!, text: s.node.textContent.trim() || 'Untitled heading', level: s.level, folded: isFolded(e.state, s.bid!) })
        const next = sections[i + 1]?.pos ?? Infinity
        while (ei < eqs.length && eqs[ei].pos < next) rows.push({ kind: 'eq', bid: eqs[ei].bid, text: eqs[ei].latex, level: s.level + 1, n: eqs[ei++].n })
      })
      return JSON.stringify(rows)
    },
  })
  const rows = JSON.parse(items) as { kind: 'heading' | 'eq'; bid: string; text: string; level: number; folded?: boolean; n?: number }[]

  return (
    <aside className="outline-panel" aria-label="Outline">
      <div className="outline-head">
        <strong>Outline</strong>
        <button className="outline-close" title="Close the outline" onClick={onClose}>
          ×
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="outline-empty">Headings (## Title) and numbered equations show up here.</p>
      ) : (
        <ul>
          {rows.map((r) => (
            <li key={r.kind + r.bid} className={`outline-row ${r.kind} l${Math.min(r.level, 4)}`}>
              {r.kind === 'heading' && (
                <button className="outline-fold" title={r.folded ? 'Show this section' : 'Hide this section'} onClick={() => toggleFold(editor.view, r.bid)}>
                  {r.folded ? '▸' : '▾'}
                </button>
              )}
              <button className="outline-go" onClick={() => goToSection(editor.view, r.bid)} title="Go there">
                {r.kind === 'eq' ? (
                  <>
                    <span className="outline-eqn">({r.n})</span>
                    <span className="outline-tex" dangerouslySetInnerHTML={{ __html: katex.renderToString(r.text || '\\square', { throwOnError: false }) }} />
                  </>
                ) : (
                  r.text
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
