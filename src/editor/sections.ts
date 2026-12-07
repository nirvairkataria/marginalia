import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type * as Y from 'yjs'

/**
 * Sections: a heading and everything under it (until the next heading of the
 * same or a higher level).
 *
 *  - Fold: the ▾ beside a heading hides its section (▸ shows it again). This is
 *    only how this device shows the note: nothing in the note changes, and ink
 *    attached to hidden blocks is hidden with them. Export and publishing
 *    always include everything.
 *  - Links: text linked to `#section-<id>` (Text bar → § Link to section) jumps
 *    to that heading when clicked, unfolding it if needed.
 */

export const SECTION_PREFIX = '#section-'

interface FoldState {
  folded: Set<string>
  /** Show everything (while exporting) */
  suspended: boolean
  decos: DecorationSet
}

const key = new PluginKey<FoldState>('sections')

/** Live editor views (for showing every section while exporting). */
const views = new Set<EditorView>()

/*
 * Folded headings on this device: one list for all notes (headings' block ids are
 * random and unique), most recent last, so it never grows without bound.
 */
const STORE = 'marginalia:folded-sections'
const MAX_STORED = 2000
function readStore(): string[] {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[]
  } catch {
    return []
  }
}
function loadFolds(): Set<string> {
  return new Set(readStore())
}
/** Remember `folded` for the headings in this note (`all`), keeping other notes' folds. */
function saveFolds(all: string[], folded: Set<string>) {
  const mine = new Set(all)
  const kept = readStore().filter((bid) => !mine.has(bid))
  const next = [...kept, ...[...folded].filter((bid) => mine.has(bid))].slice(-MAX_STORED)
  try {
    localStorage.setItem(STORE, JSON.stringify(next))
  } catch {
    /* this session only */
  }
}

/** Top-level headings and the blocks of their sections. */
export function sectionsOf(doc: PMNode): { pos: number; node: PMNode; level: number; bid: string | null; end: number }[] {
  const tops: { pos: number; node: PMNode }[] = []
  doc.forEach((node, pos) => tops.push({ pos, node }))
  const out: { pos: number; node: PMNode; level: number; bid: string | null; end: number }[] = []
  tops.forEach((t, i) => {
    if (t.node.type.name !== 'heading') return
    const level = t.node.attrs.level as number
    let end = doc.content.size
    for (let j = i + 1; j < tops.length; j++) {
      const n = tops[j].node
      if (n.type.name === 'heading' && (n.attrs.level as number) <= level) {
        end = tops[j].pos
        break
      }
    }
    out.push({ pos: t.pos, node: t.node, level, bid: (t.node.attrs.bid as string | null) ?? null, end })
  })
  return out
}

function toggleWidget(bid: string, folded: boolean) {
  return () => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `fold-toggle${folded ? ' folded' : ''}`
    b.contentEditable = 'false'
    b.dataset.inkIgnore = ''
    b.dataset.fold = bid
    b.title = folded ? 'Show this section' : 'Hide this section (only on this device; the note doesn’t change)'
    b.setAttribute('aria-expanded', String(!folded))
    b.textContent = folded ? '▸' : '▾'
    return b
  }
}

function build(doc: PMNode, folded: Set<string>, suspended: boolean): DecorationSet {
  const decos: Decoration[] = []
  let hiddenUntil = -1
  for (const s of sectionsOf(doc)) {
    if (!s.bid) continue
    const isFolded = !suspended && folded.has(s.bid)
    if (s.pos >= hiddenUntil) {
      decos.push(Decoration.widget(s.pos + 1, toggleWidget(s.bid, isFolded), { side: -1, key: `fold-${s.bid}-${isFolded}`, ignoreSelection: true }))
    }
    if (!isFolded) continue
    decos.push(Decoration.node(s.pos, s.pos + s.node.nodeSize, { class: 'is-folded' }))
    // Hide the section's blocks.
    doc.forEach((node, pos) => {
      if (pos > s.pos && pos < s.end) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'pm-folded' }))
    })
    hiddenUntil = Math.max(hiddenUntil, s.end)
  }
  return DecorationSet.create(doc, decos)
}

function relayout(view: EditorView) {
  view.dom.closest('.page')?.dispatchEvent(new CustomEvent('marginalia:relayout'))
}

function setFolded(view: EditorView, folded: Set<string>) {
  saveFolds(
    sectionsOf(view.state.doc).flatMap((x) => (x.bid ? [x.bid] : [])),
    folded,
  )
  view.dispatch(view.state.tr.setMeta(key, { folded }).setMeta('addToHistory', false))
  requestAnimationFrame(() => relayout(view))
}

/** Whether a heading's section is folded (on this device). */
export function isFolded(state: EditorState, bid: string): boolean {
  return !!key.getState(state)?.folded.has(bid)
}

/** Fold or unfold a heading's section. */
export function toggleFold(view: EditorView, bid: string) {
  const cur = key.getState(view.state)
  if (!cur) return
  const folded = new Set(cur.folded)
  if (folded.has(bid)) folded.delete(bid)
  else folded.add(bid)
  setFolded(view, folded)
}

/** Scroll to a heading (by block id), unfolding the sections that hide it. */
export function goToSection(view: EditorView, bid: string): boolean {
  const state = key.getState(view.state)
  let target: number | null = null
  view.state.doc.descendants((node, pos) => {
    if (target !== null) return false
    if (node.attrs?.bid === bid) target = pos
    return true
  })
  if (target === null) return false
  if (state?.folded.size) {
    const folded = new Set(state.folded)
    for (const s of sectionsOf(view.state.doc)) if (s.bid && folded.has(s.bid) && target >= s.pos && target < s.end) folded.delete(s.bid)
    if (folded.size !== state.folded.size) setFolded(view, folded)
  }
  const at = target
  requestAnimationFrame(() => {
    const el = view.nodeDOM(at)
    if (!(el instanceof HTMLElement)) return
    const scroller = el.closest('.scroller')
    if (scroller) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 150
    else el.scrollIntoView({ block: 'start' })
    el.classList.remove('section-flash')
    void el.offsetWidth
    el.classList.add('section-flash')
    window.setTimeout(() => el.classList.remove('section-flash'), 1600)
  })
  return true
}

/** Run `fn` with every section shown (export / publishing), then fold them again. */
export async function withAllSections<T>(fn: () => Promise<T>): Promise<T> {
  const folded = [...views].filter((v) => key.getState(v.state)?.folded.size)
  for (const v of folded) v.dispatch(v.state.tr.setMeta(key, { suspended: true }).setMeta('addToHistory', false))
  if (folded.length) {
    for (const v of folded) relayout(v)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  }
  try {
    return await fn()
  } finally {
    for (const v of folded) {
      v.dispatch(v.state.tr.setMeta(key, { suspended: false }).setMeta('addToHistory', false))
      relayout(v)
    }
  }
}

export const Sections = Extension.create<{ doc: Y.Doc | null }>({
  name: 'sections',
  addOptions: () => ({ doc: null }),

  addProseMirrorPlugins() {
    return [
      new Plugin<FoldState>({
        key,
        state: {
          init: (_, state: EditorState) => {
            const folded = loadFolds()
            return { folded, suspended: false, decos: build(state.doc, folded, false) }
          },
          apply(tr, value, _old, state) {
            const meta = tr.getMeta(key) as { folded?: Set<string>; suspended?: boolean } | undefined
            if (!meta && !tr.docChanged) return value
            const folded = meta?.folded ?? value.folded
            const suspended = meta?.suspended ?? value.suspended
            return { folded, suspended, decos: build(state.doc, folded, suspended) }
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.decos,
          handleDOMEvents: {
            mousedown: (view, e) => {
              const t = e.target as HTMLElement
              const toggle = t.closest?.<HTMLElement>('.fold-toggle')
              if (toggle?.dataset.fold) {
                e.preventDefault()
                const cur = key.getState(view.state)
                if (!cur) return true
                const folded = new Set(cur.folded)
                if (folded.has(toggle.dataset.fold)) folded.delete(toggle.dataset.fold)
                else folded.add(toggle.dataset.fold)
                setFolded(view, folded)
                return true
              }
              return false
            },
          },
          handleClick: (view, _pos, e) => {
            const a = (e.target as HTMLElement).closest?.('a')
            const href = a?.getAttribute('href') ?? ''
            if (!href.startsWith(SECTION_PREFIX)) return false
            e.preventDefault()
            if (!goToSection(view, href.slice(SECTION_PREFIX.length))) a?.setAttribute('title', 'That section was deleted')
            return true
          },
        },
        view: (view) => {
          views.add(view)
          return { destroy: () => views.delete(view) }
        },
      }),
    ]
  },
})
