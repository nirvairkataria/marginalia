import { InputRule, mergeAttributes, Node, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { NodeSelection, Selection } from '@tiptap/pm/state'
import type { NodeView } from '@tiptap/pm/view'
import katex from 'katex'
import { createInkPad } from '../hwmath/pad'
import { MathfieldElement } from 'mathlive'
import { getSettings } from '../lib/settings'
import { stepsFrom } from './mathSteps'
import { evaluateLatex, type EvalAction } from './evaluate'

/**
 * Inline math  ($x^2$)  and display math  ($$ + Enter).
 *
 * Both are atom nodes storing raw LaTeX in a `latex` attribute. They render
 * with KaTeX; clicking one (or pressing Enter while it is selected) opens a
 * MathLive WYSIWYG field with a synced raw-LaTeX box underneath.
 */

/** `$...$` typed inline. Content must not start or end with whitespace, so "$5 and $" stays text. */
const INLINE_MATH_INPUT = /(^|[^$\\])\$([^\s$](?:[^$\n]*[^\s$\\])?)\$$/
/** `$$...$$` typed as a whole paragraph. */
const BLOCK_MATH_INPUT = /^\$\$([^$]+)\$\$$/

export const EDIT_MATH_EVENT = 'marginalia:edit-math'

/** The next equation editor to open starts in handwriting (✎ Write) mode: the √ pen gesture. */
// Not cleared when used: the new node's view can be re-created straight away (when it
// gets its block id), and the new view must open in handwriting mode too.
let writeNext = false
let writeTimer: ReturnType<typeof setTimeout> | undefined
export function openNextEquationInWriteMode() {
  writeNext = true
  clearTimeout(writeTimer)
  // Only the equation being opened now: never a later, unrelated one.
  writeTimer = setTimeout(() => (writeNext = false), 800)
}

/**
 * Shortcuts menu in the equation editor: templates inserted at the cursor.
 * `#?` marks a slot to fill in (a placeholder box when typing visually).
 */
const SHORTCUTS: { group: string; items: { label: string; tex: string; title?: string }[] }[] = [
  {
    group: 'Basics',
    items: [
      { label: 'a/b', tex: '\\frac{#?}{#?}', title: 'Fraction' },
      { label: '√x', tex: '\\sqrt{#?}', title: 'Square root' },
      { label: 'ⁿ√x', tex: '\\sqrt[#?]{#?}', title: 'n-th root' },
      { label: 'xⁿ', tex: '{#?}^{#?}', title: 'Power' },
      { label: 'xₙ', tex: '{#?}_{#?}', title: 'Subscript' },
      { label: '|x|', tex: '\\left|#?\\right|', title: 'Absolute value' },
      { label: '( )', tex: '\\left(#?\\right)', title: 'Brackets that grow with their content' },
      { label: '(n k)', tex: '\\binom{#?}{#?}', title: 'Binomial coefficient' },
      { label: 'v⃗', tex: '\\vec{#?}', title: 'Vector' },
      { label: 'x̄', tex: '\\overline{#?}', title: 'Bar / mean' },
      { label: 'text', tex: '\\text{#?}', title: 'Words inside maths' },
    ],
  },
  {
    group: 'Calculus',
    items: [
      { label: '∫ₐᵇ', tex: '\\int_{#?}^{#?} #? \\, d#?', title: 'Definite integral' },
      { label: '∫', tex: '\\int #? \\, d#?', title: 'Integral' },
      { label: 'Σ', tex: '\\sum_{#?}^{#?} #?', title: 'Sum' },
      { label: 'Π', tex: '\\prod_{#?}^{#?} #?', title: 'Product' },
      { label: 'lim', tex: '\\lim_{#? \\to #?} #?', title: 'Limit' },
      { label: 'd/dx', tex: '\\frac{d}{d#?} #?', title: 'Derivative' },
      { label: '∂/∂x', tex: '\\frac{\\partial #?}{\\partial #?}', title: 'Partial derivative' },
    ],
  },
  {
    group: 'Structures',
    items: [
      { label: 'Matrix 2×2', tex: '\\begin{pmatrix} #? & #? \\\\ #? & #? \\end{pmatrix}' },
      { label: 'Matrix 3×3', tex: '\\begin{pmatrix} #? & #? & #? \\\\ #? & #? & #? \\\\ #? & #? & #? \\end{pmatrix}' },
      { label: 'Determinant', tex: '\\begin{vmatrix} #? & #? \\\\ #? & #? \\end{vmatrix}' },
      { label: 'Cases', tex: 'f(x) = \\begin{cases} #? & \\text{if } #? \\\\ #? & \\text{otherwise} \\end{cases}', title: 'Piecewise function' },
      { label: 'System', tex: '\\begin{cases} #? \\\\ #? \\end{cases}', title: 'System of equations' },
      { label: 'Aligned', tex: '\\begin{aligned} #? &= #? \\\\ &= #? \\end{aligned}', title: 'Lines lined up on the = sign' },
      { label: 'Column vector', tex: '\\begin{pmatrix} #? \\\\ #? \\\\ #? \\end{pmatrix}' },
    ],
  },
]

/** How an equation is typed: raw LaTeX, or visually like Word's equation editor. */
export type MathInputStyle = 'latex' | 'visual'

function renderKatex(el: HTMLElement, latex: string, displayMode: boolean) {
  if (!latex.trim()) {
    el.innerHTML = ''
    el.textContent = displayMode ? 'Empty equation' : '∅'
    el.classList.add('math-empty')
    return
  }
  el.classList.remove('math-empty')
  katex.render(latex, el, { displayMode, throwOnError: false, output: 'html' })
}

class MathView implements NodeView {
  dom: HTMLElement
  private renderEl: HTMLElement
  private panel: HTMLElement | null = null
  private node: PMNode
  private closing = false
  private mode: MathInputStyle = 'latex'
  private editor: Editor
  private getPos: () => number | undefined
  private display: boolean
  /** Equation editor: whether the equation is numbered (applied when it closes) */
  private numbered = false

  constructor(node: PMNode, editor: Editor, getPos: () => number | undefined, display: boolean) {
    this.node = node
    this.editor = editor
    this.getPos = getPos
    this.display = display
    this.dom = document.createElement(display ? 'div' : 'span')
    this.dom.className = display ? 'math-node math-block' : 'math-node math-inline'
    this.dom.contentEditable = 'false'
    this.renderEl = document.createElement(display ? 'div' : 'span')
    this.renderEl.className = 'math-render'
    this.dom.appendChild(this.renderEl)
    renderKatex(this.renderEl, node.attrs.latex, display)
    if (node.attrs.bid) this.dom.dataset.bid = node.attrs.bid

    this.dom.addEventListener('mousedown', (e) => {
      if (this.panel?.contains(e.target as globalThis.Node)) return
      if (!this.editor.isEditable) return
      e.preventDefault()
      this.open()
    })
    this.dom.addEventListener(EDIT_MATH_EVENT, (e) => {
      if ((e as CustomEvent<{ write?: boolean } | null>).detail?.write) openNextEquationInWriteMode()
      this.open()
    })

    // Freshly inserted empty equations open straight into edit mode.
    if (!node.attrs.latex && editor.isEditable) queueMicrotask(() => this.open())
  }

  private open() {
    if (this.panel) return
    const latex: string = this.node.attrs.latex
    const panel = document.createElement('div')
    panel.className = 'math-panel'
    // The page's pen ink never draws on the equation editor (it sits on top of the note).
    panel.dataset.inkIgnore = ''

    const mf = new MathfieldElement()
    mf.value = latex
    mf.mathVirtualKeyboardPolicy = 'manual'
    mf.className = 'math-field'

    const raw = document.createElement('textarea')
    raw.className = 'math-raw'
    raw.spellcheck = false
    raw.rows = 1
    raw.value = latex
    raw.placeholder = 'LaTeX'

    // Each equation remembers how it was written; new ones follow how they were started.
    this.mode = (this.node.attrs.input as MathInputStyle | null) ?? getSettings().mathInput
    const hint = document.createElement('div')
    hint.className = 'math-hint'
    const hintText = document.createElement('span')
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'math-toggle'
    const focusInput = () => {
      if (this.mode === 'latex') {
        raw.focus()
        raw.setSelectionRange(raw.value.length, raw.value.length)
      } else {
        mf.focus()
        mf.executeCommand('moveToMathfieldEnd')
      }
    }
    const applyMode = (m: MathInputStyle) => {
      this.mode = m
      raw.hidden = m === 'visual'
      toggle.textContent = m === 'visual' ? 'Type LaTeX instead' : 'Type visually instead'
      toggle.title = m === 'visual' ? 'Show the LaTeX box and type there' : 'Hide the LaTeX box and type into the formula (Word-style)'
      hintText.textContent =
        m === 'visual'
          ? 'Type naturally: a/b, x^2, sqrt, alpha, int, sum (\\ for a LaTeX command) · Enter to save · Esc to cancel'
          : 'LaTeX · Enter to save · Shift+Enter for a new line · Esc to cancel'
    }
    applyMode(this.mode)
    toggle.addEventListener('mousedown', (e) => e.preventDefault())
    toggle.addEventListener('click', () => {
      applyMode(this.mode === 'latex' ? 'visual' : 'latex')
      focusInput()
    })
    // Handwriting: write the maths with the pen and have it turned into LaTeX.
    const write = document.createElement('button')
    write.type = 'button'
    write.className = 'math-toggle math-write'
    write.textContent = '✎ Write'
    write.title = 'Write the maths by hand (pen or mouse)'
    let pad: ReturnType<typeof createInkPad> | null = null
    const setValue = (v: string) => {
      raw.value = v
      mf.setValue(v, { silenceNotifications: true })
      preview(v)
    }
    const insertAtCursor = (v: string) => {
      if (this.mode === 'visual') {
        mf.focus()
        mf.insert(v, { insertionMode: 'replaceSelection', format: 'latex' })
        raw.value = mf.getValue('latex-without-placeholders')
        preview(mf.value)
      } else {
        const a = raw.selectionStart ?? raw.value.length
        const b = raw.selectionEnd ?? raw.value.length
        setValue(raw.value.slice(0, a) + v + raw.value.slice(b))
        raw.focus()
        raw.setSelectionRange(a + v.length, a + v.length)
      }
    }
    const closePad = () => {
      pad?.destroy()
      pad = null
      write.classList.remove('active')
      focusInput()
    }
    write.addEventListener('mousedown', (e) => e.preventDefault())
    const toggleWrite = () => {
      if (pad) return closePad()
      const empty = !current().trim()
      pad = createInkPad({
        preview: (el, v) => renderKatex(el, v, false),
        onClose: closePad,
        ...(empty
          ? { onLive: (v: string) => setValue(v) }
          : {
              onInsert: (v: string) => (insertAtCursor(v), pad?.clear()),
              onReplace: (v: string) => (setValue(v), pad?.clear()),
            }),
      })
      panel.insertBefore(pad.el, hint)
      write.classList.add('active')
    }
    write.addEventListener('click', toggleWrite)
    // Shortcuts: templates (fractions, integrals, matrices…) and step-by-step mode.
    const shortcuts = document.createElement('button')
    shortcuts.type = 'button'
    shortcuts.className = 'math-toggle math-shortcuts'
    shortcuts.textContent = '∑ Shortcuts'
    shortcuts.title = 'Templates: fractions, integrals, matrices, cases… and step-by-step solutions'
    let menu: HTMLElement | null = null
    const closeMenu = () => {
      menu?.remove()
      menu = null
      shortcuts.classList.remove('active')
    }
    const insertTemplate = (tex: string) => {
      if (this.mode === 'visual') {
        mf.focus()
        mf.insert(tex, { insertionMode: 'replaceSelection', format: 'latex', selectionMode: 'placeholder' })
        raw.value = mf.getValue('latex-without-placeholders')
        preview(mf.value)
      } else {
        const a = raw.selectionStart ?? raw.value.length
        const b = raw.selectionEnd ?? raw.value.length
        const slot = tex.indexOf('#?')
        const text = tex.replace(/#\?/g, '')
        raw.value = raw.value.slice(0, a) + text + raw.value.slice(b)
        mf.setValue(raw.value, { silenceNotifications: true })
        preview(raw.value)
        raw.focus()
        const at = a + (slot >= 0 ? slot : text.length)
        raw.setSelectionRange(at, at)
      }
    }
    shortcuts.addEventListener('mousedown', (e) => e.preventDefault())
    shortcuts.addEventListener('click', () => {
      if (menu) return closeMenu()
      menu = document.createElement('div')
      menu.className = 'math-shortcuts-menu'
      if (this.display) {
        const steps = document.createElement('button')
        steps.type = 'button'
        steps.className = 'math-shortcut steps'
        steps.innerHTML = '<strong>⇔ Step-by-step</strong><span>Turn this into a worked solution: steps with ⇒ / = and reasons</span>'
        steps.addEventListener('mousedown', (e) => e.preventDefault())
        steps.addEventListener('click', () => this.toSteps(current()))
        menu.append(steps)
      }
      for (const g of SHORTCUTS) {
        const head = document.createElement('div')
        head.className = 'math-shortcuts-group'
        head.textContent = g.group
        const row = document.createElement('div')
        row.className = 'math-shortcuts-row'
        for (const it of g.items) {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'math-shortcut'
          b.textContent = it.label
          b.title = it.title ?? it.label
          b.addEventListener('mousedown', (e) => e.preventDefault())
          b.addEventListener('click', () => {
            closeMenu()
            insertTemplate(it.tex)
          })
          row.append(b)
        }
        menu.append(head, row)
      }
      shortcuts.classList.add('active')
      panel.insertBefore(menu, hint)
    })
    // Evaluate: value, simplify, solve, d/dx, ∫ (Compute Engine, offline).
    const evaluate = document.createElement('button')
    evaluate.type = 'button'
    evaluate.className = 'math-toggle math-evaluate'
    evaluate.textContent = '= Evaluate'
    evaluate.title = 'Work it out: value, simplify, solve, derivative, integral'
    let evalBox: HTMLElement | null = null
    const closeEval = () => {
      evalBox?.remove()
      evalBox = null
      evaluate.classList.remove('active')
    }
    const runEval = async (action: EvalAction, variable?: string) => {
      if (!evalBox) return
      const result = evalBox.querySelector<HTMLElement>('.math-eval-result')!
      const actions = evalBox.querySelector<HTMLElement>('.math-eval-actions')!
      result.textContent = 'Working…'
      try {
        const r = await evaluateLatex(current(), action, variable)
        result.replaceChildren()
        const label = document.createElement('span')
        label.className = 'math-eval-label'
        label.textContent = r.label
        const out = document.createElement('span')
        out.className = 'math-eval-tex'
        katex.render(r.latex, out, { throwOnError: false })
        const insert = document.createElement('button')
        insert.type = 'button'
        insert.className = 'math-toggle primary'
        insert.textContent = r.replace ? 'Use' : 'Insert'
        insert.title = r.replace ? 'Put this in the equation' : 'Add it after the equation'
        insert.addEventListener('mousedown', (e) => e.preventDefault())
        insert.addEventListener('click', () => {
          const base = current().trim().replace(/=\s*$/, '').trim()
          setValue(r.replace ?? `${base} ${r.latex}`)
          closeEval()
          focusInput()
        })
        result.append(label, out, insert)
        // Actions that fit this expression
        actions.replaceChildren()
        const chip = (text: string, act: EvalAction, v?: string) => {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'math-shortcut'
          b.textContent = text
          b.addEventListener('mousedown', (e) => e.preventDefault())
          b.addEventListener('click', () => void runEval(act, v))
          actions.append(b)
        }
        if (r.isEquation) for (const u of r.unknowns.slice(0, 4)) chip(`Solve for ${u}`, 'solve', u)
        else {
          chip('Value', 'value')
          chip('Simplify', 'simplify')
          if (r.unknowns.length) {
            chip('Expand', 'expand')
            chip('Factor', 'factor')
            for (const u of r.unknowns.slice(0, 3)) {
              chip(`d/d${u}`, 'derivative', u)
              chip(`∫ d${u}`, 'integral', u)
            }
          }
        }
      } catch (err) {
        result.textContent = err instanceof Error ? err.message : String(err)
      }
    }
    evaluate.addEventListener('mousedown', (e) => e.preventDefault())
    evaluate.addEventListener('click', () => {
      if (evalBox) return closeEval()
      evalBox = document.createElement('div')
      evalBox.className = 'math-eval'
      const result = document.createElement('div')
      result.className = 'math-eval-result'
      const actions = document.createElement('div')
      actions.className = 'math-eval-actions'
      evalBox.append(result, actions)
      evaluate.classList.add('active')
      panel.insertBefore(evalBox, hint)
      void runEval('auto')
    })
    // Display equations can be numbered (1), (2)… and referred to from the text.
    let numbered = !!this.node.attrs.numbered
    const number = document.createElement('button')
    number.type = 'button'
    number.className = 'math-toggle math-number'
    const showNumber = () => {
      number.textContent = numbered ? '# Numbered' : '# Number'
      number.classList.toggle('active', numbered)
      number.title = numbered ? 'Numbered: refer to it from the text with § → Equations. Click to stop numbering it.' : 'Number this equation (1), (2)…, so the text can refer to it'
    }
    showNumber()
    number.addEventListener('mousedown', (e) => e.preventDefault())
    number.addEventListener('click', () => {
      numbered = !numbered
      this.numbered = numbered
      showNumber()
    })
    this.numbered = numbered
    hint.append(hintText, evaluate, shortcuts, write)
    if (this.display) hint.append(number)
    hint.append(toggle)

    panel.append(mf, raw, hint)
    this.dom.appendChild(panel)
    this.dom.classList.add('editing')
    this.panel = panel

    const preview = (value: string) => renderKatex(this.renderEl, value, this.display)
    // Current value from whichever input is in use (MathLive's own value can contain
    // \placeholder{} slots, and its input event can lag behind the last keystroke).
    const current = () => (this.mode === 'visual' ? mf.getValue('latex-without-placeholders') : raw.value)
    mf.addEventListener('input', () => {
      raw.value = mf.getValue('latex-without-placeholders')
      preview(mf.value)
    })
    raw.addEventListener('input', () => {
      mf.setValue(raw.value, { silenceNotifications: true })
      preview(raw.value)
    })

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        this.close(null)
      } else if (e.key === 'Enter' && !(e.shiftKey && e.target === raw)) {
        e.preventDefault()
        this.close(current())
      }
    }
    panel.addEventListener('keydown', onKey, true)
    this.closePad = () => pad?.destroy()
    panel.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as globalThis.Node | null
      if (next && panel.contains(next)) return
      // MathLive moves focus around internally; re-check after it settles.
      setTimeout(() => {
        if (this.panel && !this.panel.contains(document.activeElement)) this.close(current())
      }, 0)
    })

    requestAnimationFrame(() => {
      // Keep the inline popover inside the page / window.
      if (!this.display) {
        const bounds = this.dom.closest('.page')?.getBoundingClientRect()
        const limit = Math.min(window.innerWidth - 8, bounds ? bounds.right - 8 : Infinity)
        const overflow = panel.getBoundingClientRect().right - limit
        if (overflow > 0) panel.style.left = `${-overflow}px`
      }
      focusInput()
    })
    // Called directly: with a pen tool picked, the page keeps clicks from reaching the button.
    if (writeNext) toggleWrite()
  }

  /** Replace this display equation with a step-by-step block starting from it. */
  private toSteps(latex: string) {
    const pos = this.getPos()
    if (pos === undefined) return
    this.close(null)
    const { view } = this.editor
    const json = stepsFrom(latex.trim())
    const node = view.state.schema.nodeFromJSON({ ...json, attrs: { ...json.attrs, bid: this.node.attrs.bid } })
    const tr = view.state.tr.replaceWith(pos, pos + this.node.nodeSize, node)
    tr.setSelection(NodeSelection.create(tr.doc, pos))
    view.dispatch(tr)
    requestAnimationFrame(() => {
      const dom = view.nodeDOM(pos)
      if (dom instanceof HTMLElement) dom.dispatchEvent(new CustomEvent('marginalia:edit-math', { detail: { addStep: !!latex.trim() } }))
    })
  }

  /** Close the editor. `latex === null` cancels; empty latex deletes the node. */
  private closePad: (() => void) | null = null

  private close(latex: string | null) {
    if (!this.panel || this.closing) return
    this.closing = true
    this.closePad?.()
    this.closePad = null
    this.panel.remove()
    this.panel = null
    this.dom.classList.remove('editing')
    this.closing = false

    const pos = this.getPos()
    if (pos === undefined) return
    const { view } = this.editor
    let tr = view.state.tr
    let after: number
    if (latex !== null && !latex.trim()) {
      tr = tr.delete(pos, pos + this.node.nodeSize)
      after = pos
    } else {
      const numberedChanged = this.display && !!this.node.attrs.numbered !== this.numbered
      if (latex !== null && (latex !== this.node.attrs.latex || this.mode !== this.node.attrs.input || numberedChanged)) {
        tr = tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, latex, input: this.mode, ...(this.display ? { numbered: this.numbered } : {}) })
      } else {
        renderKatex(this.renderEl, this.node.attrs.latex, this.display)
      }
      after = pos + this.node.nodeSize
    }
    tr = tr.setSelection(Selection.near(tr.doc.resolve(Math.min(after, tr.doc.content.size)), 1))
    view.dispatch(tr)
    view.focus()
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false
    this.node = node
    if (!this.panel) renderKatex(this.renderEl, node.attrs.latex, this.display)
    if (node.attrs.bid) this.dom.dataset.bid = node.attrs.bid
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
    this.closePad?.()
    this.panel?.remove()
  }
}

function enterOpensMath(editor: Editor, typeName: string) {
  const { selection } = editor.state
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== typeName) return false
  const dom = editor.view.nodeDOM(selection.from)
  if (!(dom instanceof HTMLElement)) return false
  dom.dispatchEvent(new CustomEvent(EDIT_MATH_EVENT))
  return true
}

const latexAttribute = {
  latex: {
    default: '',
    parseHTML: (el: HTMLElement) => el.getAttribute('data-latex') ?? el.textContent ?? '',
    renderHTML: (attrs: Record<string, unknown>) => ({ 'data-latex': attrs.latex }),
  },
  /** 'latex' | 'visual' | null (null = use the default from Settings) */
  input: {
    default: null,
    parseHTML: (el: HTMLElement) => el.getAttribute('data-input'),
    renderHTML: (attrs: Record<string, unknown>) => (attrs.input ? { 'data-input': attrs.input } : {}),
  },
}

export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes: () => latexAttribute,

  parseHTML: () => [{ tag: 'span[data-type="inline-math"]' }],

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math' }), `$${node.attrs.latex}$`]
  },

  renderText: ({ node }) => `$${node.attrs.latex}$`,

  addNodeView() {
    return ({ node, editor, getPos }) => new MathView(node, editor, getPos, false)
  },

  addInputRules() {
    return [
      new InputRule({
        find: INLINE_MATH_INPUT,
        handler: ({ state, range, match }) => {
          const start = range.from + match[1].length
          state.tr.replaceWith(start, range.to, this.type.create({ latex: match[2], input: 'latex' }))
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => enterOpensMath(editor, this.name),
      // Word's "insert equation" shortcut: starts a visual (Word-style) equation
      'Alt-=': ({ editor }) => editor.chain().focus().insertContent({ type: this.name, attrs: { latex: '', input: 'visual' } }).run(),
      // ...and its display-equation sibling
      'Alt-Shift-=': ({ editor }) => editor.chain().focus().insertContent({ type: 'blockMath', attrs: { latex: '', input: 'visual' } }).run(),
    }
  },
})

export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes: () => latexAttribute,

  parseHTML: () => [{ tag: 'div[data-type="block-math"]' }],

  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'block-math' }), `$$${node.attrs.latex}$$`]
  },

  renderText: ({ node }) => `$$\n${node.attrs.latex}\n$$`,

  addNodeView() {
    return ({ node, editor, getPos }) => new MathView(node, editor, getPos, true)
  },

  addInputRules() {
    return [
      new InputRule({
        find: BLOCK_MATH_INPUT,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from)
          if ($from.parent.type.name !== 'paragraph' || $from.depth !== 1) return null
          state.tr.replaceWith($from.before(), $from.after(), this.type.create({ latex: match[1], input: 'latex' }))
        },
      }),
    ]
  },

  addKeyboardShortcuts() {
    return { Enter: ({ editor }) => enterOpensMath(editor, this.name) }
  },
})
