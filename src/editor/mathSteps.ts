import { mergeAttributes, Node, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Selection } from '@tiptap/pm/state'
import type { NodeView } from '@tiptap/pm/view'
import katex from 'katex'

/**
 * Step-by-step maths: a worked solution as rows of
 *
 *    [relation]  equation            (explanation)
 *
 * e.g.   2x + 3 = 7
 *      ⇔ 2x = 4                     (subtract 3)
 *      ⇔ x = 2                      (divide by 2)
 *
 * plus full-width explanation lines between steps. The relation is off for
 * the first step. Explanations are text with $maths$ (or plain LaTeX).
 * Stored as JSON in the `rows` attribute; click the block to edit it.
 */

export type StepRow = { kind: 'step'; rel: string; eq: string; note: string } | { kind: 'text'; text: string }

export const RELATIONS: { value: string; label: string }[] = [
  { value: '', label: '—' },
  { value: '=', label: '=' },
  { value: '\\Rightarrow', label: '⇒' },
  { value: '\\Leftrightarrow', label: '⇔' },
  { value: '\\Leftarrow', label: '⇐' },
  { value: '\\approx', label: '≈' },
  { value: '\\equiv', label: '≡' },
  { value: '\\le', label: '≤' },
  { value: '\\ge', label: '≥' },
  { value: '<', label: '<' },
  { value: '>', label: '>' },
  { value: '\\therefore', label: '∴' },
]

export function parseRows(raw: unknown): StepRow[] {
  try {
    const rows = typeof raw === 'string' ? (JSON.parse(raw) as StepRow[]) : []
    if (Array.isArray(rows) && rows.length) return rows
  } catch {
    /* fall through */
  }
  return [{ kind: 'step', rel: '', eq: '', note: '' }]
}

const looksLikeLatex = (s: string) => /\\[a-zA-Z]|[\^_{}]/.test(s)

/** Text with $inline maths$; text without $ but with LaTeX commands is typeset as maths. */
export function renderMixed(el: HTMLElement, text: string) {
  el.replaceChildren()
  const t = text.trim()
  if (!t) return
  if (!t.includes('$')) {
    if (looksLikeLatex(t)) katex.render(t, el, { throwOnError: false, output: 'html' })
    else el.textContent = t
    return
  }
  const parts = t.split(/(\$[^$]+\$)/)
  for (const p of parts) {
    if (!p) continue
    if (p.startsWith('$') && p.endsWith('$') && p.length > 2) {
      const span = document.createElement('span')
      katex.render(p.slice(1, -1), span, { throwOnError: false, output: 'html' })
      el.append(span)
    } else el.append(document.createTextNode(p))
  }
}

function renderRows(el: HTMLElement, rows: StepRow[], brackets: string) {
  el.replaceChildren()
  const [open, close] = brackets === 'square' ? ['[', ']'] : ['(', ')']
  for (const row of rows) {
    if (row.kind === 'text') {
      const t = document.createElement('div')
      t.className = 'steps-text'
      renderMixed(t, row.text)
      if (!row.text.trim()) t.classList.add('steps-empty')
      el.append(t)
      continue
    }
    const rel = document.createElement('div')
    rel.className = 'steps-rel'
    if (row.rel) katex.render(row.rel, rel, { throwOnError: false, output: 'html', displayMode: false })
    const eq = document.createElement('div')
    eq.className = 'steps-eq'
    if (row.eq.trim()) katex.render(row.eq, eq, { throwOnError: false, output: 'html', displayMode: false })
    else eq.textContent = ' '
    const note = document.createElement('div')
    note.className = 'steps-note'
    if (row.note.trim()) {
      const body = document.createElement('span')
      renderMixed(body, row.note)
      note.append(open, body, close)
    }
    el.append(rel, eq, note)
  }
  if (rows.every((r) => (r.kind === 'step' ? !r.eq.trim() : !r.text.trim()))) {
    el.replaceChildren()
    const empty = document.createElement('div')
    empty.className = 'steps-placeholder'
    empty.textContent = 'Empty step-by-step solution'
    el.append(empty)
  }
}

/** LaTeX for one step-by-step block (Markdown export): aligned steps, explanation lines as text. */
export function stepsToMarkdown(rowsAttr: unknown, brackets: string): string {
  const rows = parseRows(rowsAttr)
  const [open, close] = brackets === 'square' ? ['[', ']'] : ['(', ')']
  const out: string[] = []
  let group: string[] = []
  const noteTex = (s: string) => (s.includes('$') || !looksLikeLatex(s) ? `\\text{${open}${s.replace(/\$([^$]+)\$/g, '$$$1$$')}${close}}` : `${open}${s}${close}`)
  const flush = () => {
    if (group.length) out.push(`$$\n\\begin{aligned}\n${group.join(' \\\\\n')}\n\\end{aligned}\n$$`)
    group = []
  }
  for (const r of rows) {
    if (r.kind === 'text') {
      flush()
      if (r.text.trim()) out.push(r.text.trim())
    } else if (r.eq.trim()) {
      group.push(`${r.rel ? `${r.rel} ` : ''}&${r.eq}${r.note.trim() ? ` && ${noteTex(r.note.trim())}` : ''}`)
    }
  }
  flush()
  return out.join('\n\n')
}

class StepsView implements NodeView {
  dom: HTMLElement
  private renderEl: HTMLElement
  private panel: HTMLElement | null = null
  private node: PMNode
  private draft: StepRow[] = []
  private brackets = 'paren'
  private editor: Editor
  private getPos: () => number | undefined

  constructor(node: PMNode, editor: Editor, getPos: () => number | undefined) {
    this.node = node
    this.editor = editor
    this.getPos = getPos
    this.dom = document.createElement('div')
    this.dom.className = 'math-steps'
    this.dom.contentEditable = 'false'
    this.renderEl = document.createElement('div')
    this.renderEl.className = 'steps-grid'
    this.dom.append(this.renderEl)
    this.paint()
    this.dom.addEventListener('mousedown', (e) => {
      if (this.panel?.contains(e.target as globalThis.Node) || !this.editor.isEditable) return
      e.preventDefault()
      this.open()
    })
    this.dom.addEventListener('marginalia:edit-math', (e) => {
      this.open()
      // Just made from an equation: carry on with the next step.
      if ((e as CustomEvent<{ addStep?: boolean }>).detail?.addStep) this.addStep(this.draft.length)
    })
    if (editor.isEditable && parseRows(node.attrs.rows).every((r) => r.kind === 'step' && !r.eq.trim())) queueMicrotask(() => this.open())
  }

  private paint(rows = parseRows(this.node.attrs.rows), brackets = this.node.attrs.brackets as string) {
    renderRows(this.renderEl, rows, brackets)
    if (this.node.attrs.bid) this.dom.dataset.bid = this.node.attrs.bid
  }

  private open(focusRow = 0) {
    if (this.panel) return
    this.draft = parseRows(this.node.attrs.rows).map((r) => ({ ...r }))
    this.brackets = (this.node.attrs.brackets as string) || 'paren'
    const panel = document.createElement('div')
    panel.className = 'math-panel steps-panel'
    panel.dataset.inkIgnore = ''
    this.panel = panel
    this.dom.classList.add('editing')
    this.dom.append(panel)
    this.build(focusRow)
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.close(false)
      }
    })
    panel.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as globalThis.Node | null
      if (next && panel.contains(next)) return
      setTimeout(() => {
        if (this.panel && !this.panel.contains(document.activeElement)) this.close(true)
      }, 0)
    })
  }

  /** (Re)build the editor rows; focus row `focus` (its equation, or its text). */
  private build(focus: number | null) {
    const panel = this.panel!
    panel.replaceChildren()
    const preview = () => this.paint(this.draft, this.brackets)
    const keep = (b: HTMLElement) => b.addEventListener('mousedown', (e) => e.preventDefault())
    const button = (label: string, title: string, fn: () => void, cls = '') => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `steps-btn ${cls}`.trim()
      b.textContent = label
      b.title = title
      keep(b)
      b.addEventListener('click', fn)
      return b
    }
    const list = document.createElement('div')
    list.className = 'steps-edit'
    let firstStep = true
    let toFocus: HTMLElement | null = null
    this.draft.forEach((row, i) => {
      const line = document.createElement('div')
      line.className = `steps-edit-row ${row.kind}`
      const remove = button('×', 'Remove this line', () => {
        this.draft.splice(i, 1)
        if (!this.draft.length) this.draft.push({ kind: 'step', rel: '', eq: '', note: '' })
        preview()
        this.build(Math.max(0, i - 1))
      }, 'remove')
      if (row.kind === 'text') {
        const t = document.createElement('textarea')
        t.rows = 2
        t.className = 'steps-input text'
        t.placeholder = 'Explanation (text; $maths$ in dollar signs)'
        t.value = row.text
        t.addEventListener('input', () => ((row.text = t.value), preview()))
        line.append(t, remove)
        if (i === focus) toFocus = t
      } else {
        const rel = document.createElement('select')
        rel.className = 'steps-rel-select'
        rel.title = firstStep ? 'Relation to the previous step (none for the first step)' : 'Relation to the previous step'
        for (const r of RELATIONS) {
          const o = document.createElement('option')
          o.value = r.value
          o.textContent = r.label
          rel.append(o)
        }
        rel.value = row.rel
        rel.addEventListener('change', () => ((row.rel = rel.value), preview()))
        const eq = document.createElement('input')
        eq.className = 'steps-input eq'
        eq.placeholder = firstStep ? 'First line, e.g. 2x + 3 = 7 (LaTeX)' : 'Next step (LaTeX)'
        eq.value = row.eq
        eq.spellcheck = false
        eq.addEventListener('input', () => ((row.eq = eq.value), preview()))
        eq.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            this.addStep(i + 1)
          }
        })
        const note = document.createElement('input')
        note.className = 'steps-input note'
        note.placeholder = 'Why? (optional)'
        note.value = row.note
        note.addEventListener('input', () => ((row.note = note.value), preview()))
        note.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            this.addStep(i + 1)
          }
        })
        line.append(rel, eq, note, remove)
        if (i === focus) toFocus = eq
        firstStep = false
      }
      list.append(line)
    })
    const bar = document.createElement('div')
    bar.className = 'steps-bar'
    const br = button(this.brackets === 'square' ? '[ ]' : '( )', 'Explanations in round or square brackets', () => {
      this.brackets = this.brackets === 'square' ? 'paren' : 'square'
      br.textContent = this.brackets === 'square' ? '[ ]' : '( )'
      preview()
    })
    const hint = document.createElement('span')
    hint.className = 'math-hint-text'
    hint.textContent = 'Enter: next step · Esc: cancel'
    bar.append(
      button('+ Add Step', 'Add a step at the end', () => this.addStep(this.draft.length), 'primary'),
      button('+ Explanation Line', 'Add a full-width explanation, then continue with more steps', () => {
        this.draft.push({ kind: 'text', text: '' })
        preview()
        this.build(this.draft.length - 1)
      }),
      br,
      hint,
      button('Done', 'Save (click outside also saves)', () => this.close(true), 'done'),
    )
    panel.append(list, bar)
    if (toFocus) requestAnimationFrame(() => (toFocus as HTMLElement).focus())
  }

  private addStep(at: number) {
    // A new step uses the same relation as the step before it (= for the second step).
    const before = this.draft.slice(0, at).filter((r): r is Extract<StepRow, { kind: 'step' }> => r.kind === 'step')
    const rel = before.length ? before[before.length - 1].rel || '=' : ''
    this.draft.splice(at, 0, { kind: 'step', rel, eq: '', note: '' })
    this.paint(this.draft, this.brackets)
    this.build(at)
  }

  private close(save: boolean) {
    if (!this.panel) return
    this.panel.remove()
    this.panel = null
    this.dom.classList.remove('editing')
    const pos = this.getPos()
    if (pos === undefined) return
    const { view } = this.editor
    let tr = view.state.tr
    const rows = this.draft.filter((r) => (r.kind === 'step' ? r.eq.trim() || r.note.trim() : r.text.trim()))
    if (save && !rows.length) {
      tr = tr.delete(pos, pos + this.node.nodeSize)
      tr = tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size)), 1))
    } else {
      if (save) tr = tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, rows: JSON.stringify(rows), brackets: this.brackets })
      else this.paint()
      const after = pos + this.node.nodeSize
      tr = tr.setSelection(Selection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size)), 1))
    }
    view.dispatch(tr)
    view.focus()
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    if (!this.panel) this.paint()
    return true
  }

  selectNode() {
    this.dom.classList.add('ProseMirror-selectednode')
  }

  deselectNode() {
    this.dom.classList.remove('ProseMirror-selectednode')
  }

  stopEvent(event: Event) {
    return !!this.panel && this.panel.contains(event.target as globalThis.Node)
  }

  ignoreMutation() {
    return true
  }

  destroy() {
    this.panel?.remove()
  }
}

export const MathSteps = Node.create({
  name: 'mathSteps',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes: () => ({
    rows: {
      default: '[]',
      parseHTML: (el: HTMLElement) => el.getAttribute('data-rows') ?? '[]',
      renderHTML: (attrs: Record<string, unknown>) => ({ 'data-rows': attrs.rows }),
    },
    /** Explanations in 'paren' ( ) or 'square' [ ] brackets */
    brackets: {
      default: 'paren',
      parseHTML: (el: HTMLElement) => el.getAttribute('data-brackets') ?? 'paren',
      renderHTML: (attrs: Record<string, unknown>) => ({ 'data-brackets': attrs.brackets }),
    },
  }),

  parseHTML: () => [{ tag: 'div[data-type="math-steps"]' }],

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'math-steps' })]
  },

  renderText: ({ node }) => stepsToMarkdown(node.attrs.rows, node.attrs.brackets),

  addNodeView() {
    return ({ node, editor, getPos }) => new StepsView(node, editor, getPos)
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state
        if (!(selection instanceof NodeSelection) || selection.node.type.name !== this.name) return false
        const dom = editor.view.nodeDOM(selection.from)
        if (!(dom instanceof HTMLElement)) return false
        dom.dispatchEvent(new CustomEvent('marginalia:edit-math'))
        return true
      },
    }
  },
})

/** A new step-by-step block starting from an equation (its first step). */
export const stepsFrom = (latex: string) => ({ type: 'mathSteps', attrs: { rows: JSON.stringify([{ kind: 'step', rel: '', eq: latex, note: '' }]) } })
