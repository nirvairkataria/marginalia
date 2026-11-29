import type { Editor } from '@tiptap/core'
import type { EditorView } from '@tiptap/pm/view'
import { getSettings, updateSettings } from '../lib/settings'
import { markdownToHtml } from './markdown'

/**
 * Pasting text that contains LaTeX: ask whether to paste it as equations or as
 * plain text (like Word's paste options), unless a default was chosen
 * (Settings → Equations → When pasting LaTeX).
 *
 * Recognised as LaTeX:
 *  - $…$, $$…$$, \(…\), \[…\] in plain text (also inside Markdown);
 *  - equations copied from web pages / ChatGPT (KaTeX or MathML with the LaTeX kept);
 *  - bare LaTeX with no delimiters, e.g. \frac{1}{2}mv^2 (pasted as one equation).
 */

export type PasteLatexChoice = 'ask' | 'latex' | 'text'

const DISPLAY = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\begin\{(equation|align|gather|multline)\*?\}/
// $…$ with no space just inside the dollars and not followed by a digit (so "$5 and $10" isn't maths)
const INLINE = /(^|[^\\$\w])\$(?=\S)([^$\n]*?\S)\$(?!\d)|\\\(.+?\\\)/
const COMMAND = /\\[a-zA-Z]{2,}/

/** Text with delimited maths ($…$, $$…$$, \(…\), \[…\]). */
export function hasDelimitedLatex(text: string): boolean {
  return DISPLAY.test(text) || INLINE.test(text)
}

/** A bare formula such as \frac{a}{b} or x^{2}+\alpha: LaTeX commands, little prose, not too long. */
export function bareLatex(text: string): string | null {
  const t = text.trim()
  if (!t || t.length > 2000 || hasDelimitedLatex(t)) return null
  const commands = t.match(/\\[a-zA-Z]+/g)?.length ?? 0
  const scripts = t.match(/[_^]\{/g)?.length ?? 0
  if (!COMMAND.test(t) && scripts === 0) return null
  // Mostly prose with a stray backslash (e.g. a Windows path) isn't a formula.
  if (/[a-z]:\\|\\\\[a-z]+\\/i.test(t)) return null
  const words = t.replace(/\\[a-zA-Z]+|\{[^}]*\}/g, ' ').match(/\b[a-zA-Z]{4,}\b/g)?.length ?? 0
  return commands + scripts >= 1 && words <= Math.max(2, commands + scripts) ? t : null
}

/** Equations in pasted HTML that keep their LaTeX (KaTeX, MathML annotations). */
export function htmlHasLatex(html: string): boolean {
  return /application\/x-tex/i.test(html)
}

interface Pending {
  text: string
  html: string
  /** How to paste "as LaTeX" */
  asLatex: () => void
}

let chooser: HTMLElement | null = null
let closeChooser: (() => void) | null = null

function pasteAsText(view: EditorView, text: string) {
  view.focus()
  view.pasteText(text)
}

/** Decide what to do with a paste containing LaTeX. Returns true if handled (or deferred to the chooser). */
export function handleLatexPaste(editor: Editor, view: EditorView, text: string, html: string, structural: boolean): boolean {
  let asLatex: (() => void) | null = null
  if (html && htmlHasLatex(html)) {
    asLatex = () => {
      view.focus()
      view.pasteHTML(html)
    }
  } else if (text && hasDelimitedLatex(text) && (!html || !structural)) {
    asLatex = () => editor.chain().focus().insertContent(markdownToHtml(text)).run()
  } else if (text && (!html || !structural)) {
    const formula = bareLatex(text)
    if (formula) {
      const block = formula.includes('\n') || /\\begin\{/.test(formula)
      asLatex = () =>
        editor
          .chain()
          .focus()
          .insertContent(block ? { type: 'blockMath', attrs: { latex: formula } } : { type: 'inlineMath', attrs: { latex: formula } })
          .run()
    }
  }
  if (!asLatex) return false

  const pref = getSettings().pasteLatex
  if (pref === 'latex') asLatex()
  else if (pref === 'text') pasteAsText(view, text || html.replace(/<[^>]+>/g, ''))
  else showChooser(view, { text: text || html.replace(/<[^>]+>/g, ''), html, asLatex })
  return true
}

function showChooser(view: EditorView, p: Pending) {
  closeChooser?.()
  const at = view.coordsAtPos(view.state.selection.from)
  const el = document.createElement('div')
  el.className = 'paste-choice'
  el.setAttribute('role', 'dialog')
  el.setAttribute('aria-label', 'Paste LaTeX as')
  el.innerHTML = `
    <div class="paste-choice-title">Paste LaTeX as…</div>
    <button type="button" data-choice="latex"><strong>Equations</strong><small>Rendered maths you can edit</small><kbd>Enter</kbd></button>
    <button type="button" data-choice="text"><strong>Plain text</strong><small>Exactly as copied, with the $ and \\ signs</small><kbd>T</kbd></button>
    <label><input type="checkbox" /> Always do this <small>(change in Settings)</small></label>`
  document.body.append(el)
  chooser = el

  // Next to the cursor, kept on screen.
  const r = el.getBoundingClientRect()
  const left = Math.min(Math.max(8, at.left), window.innerWidth - r.width - 8)
  const below = at.bottom + 6
  const top = below + r.height > window.innerHeight - 8 ? Math.max(8, at.top - r.height - 6) : below
  el.style.left = `${left}px`
  el.style.top = `${top}px`

  const remember = el.querySelector<HTMLInputElement>('input')!
  const choose = (c: 'latex' | 'text' | null) => {
    close()
    if (!c) return view.focus()
    if (remember.checked) updateSettings({ pasteLatex: c })
    if (c === 'latex') p.asLatex()
    else pasteAsText(view, p.text)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') choose('latex')
    else if (e.key.toLowerCase() === 't' && !e.ctrlKey && !e.metaKey) choose('text')
    else if (e.key === 'Escape') choose(null)
    else return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const onDown = (e: PointerEvent) => {
    if (!el.contains(e.target as Node)) choose(null)
  }
  // Keep the editor's cursor where it is while choosing.
  el.addEventListener('mousedown', (e) => {
    if (!(e.target as HTMLElement).closest('label')) e.preventDefault()
  })
  for (const b of el.querySelectorAll<HTMLButtonElement>('button')) b.addEventListener('click', () => choose(b.dataset.choice as 'latex' | 'text'))
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pointerdown', onDown, true)
  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onDown, true)
    el.remove()
    if (chooser === el) chooser = null
    closeChooser = null
  }
  closeChooser = close
}
