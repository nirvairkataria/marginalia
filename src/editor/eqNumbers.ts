import { Extension, mergeAttributes, Node } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { goToSection } from './sections'

/**
 * Equation numbers and references.
 *
 *  - A display equation can be numbered (equation editor → "# Number"): numbered
 *    equations count (1), (2)… in document order, shown at the right.
 *  - A reference (Text bar → § → Equations) is a small inline element that
 *    always shows its equation's *current* number, so it stays right when
 *    equations are added, removed or moved, and jumps to it when clicked.
 *
 * Numbers aren't stored: they're worked out from the note each time it changes.
 */

const key = new PluginKey<DecorationSet>('eqNumbers')

/** Numbered equations in document order: block id → number. */
export function equationNumbers(doc: PMNode): Map<string, number> {
  const out = new Map<string, number>()
  doc.descendants((node) => {
    if (node.type.name === 'blockMath' && node.attrs.numbered && node.attrs.bid) out.set(node.attrs.bid as string, out.size + 1)
    return node.type.name !== 'blockMath'
  })
  return out
}

/** Numbered equations with their LaTeX (for pickers and the outline). */
export function numberedEquations(doc: PMNode): { bid: string; n: number; latex: string; pos: number }[] {
  const out: { bid: string; n: number; latex: string; pos: number }[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'blockMath' && node.attrs.numbered && node.attrs.bid) out.push({ bid: node.attrs.bid as string, n: out.length + 1, latex: node.attrs.latex as string, pos })
    return node.type.name !== 'blockMath'
  })
  return out
}

function build(doc: PMNode): DecorationSet {
  const numbers = equationNumbers(doc)
  const decos: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'blockMath' && node.attrs.numbered && node.attrs.bid) {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { 'data-eqnum': String(numbers.get(node.attrs.bid as string)) }))
    } else if (node.type.name === 'eqRef') {
      const n = numbers.get(node.attrs.target as string)
      decos.push(Decoration.node(pos, pos + node.nodeSize, { 'data-eqnum': n ? String(n) : '?', title: n ? `Go to equation (${n})` : 'That equation is no longer numbered or was deleted' }))
    }
    return true
  })
  return DecorationSet.create(doc, decos)
}

/** `numbered` on display equations. */
export const EquationNumbers = Extension.create({
  name: 'equationNumbers',

  addGlobalAttributes() {
    return [
      {
        types: ['blockMath'],
        attributes: {
          numbered: {
            default: false,
            parseHTML: (el) => el.getAttribute('data-numbered') === 'true',
            renderHTML: (attrs) => (attrs.numbered ? { 'data-numbered': 'true' } : {}),
          },
        },
      },
    ]
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, value, _old, state) => (tr.docChanged ? build(state.doc) : value),
        },
        props: {
          decorations: (state) => key.getState(state),
          handleClick: (view, _pos, e) => {
            const ref = (e.target as HTMLElement).closest?.<HTMLElement>('[data-type="eq-ref"]')
            const target = ref?.dataset.target
            if (!target) return false
            e.preventDefault()
            goToSection(view, target)
            return true
          },
        },
      }),
    ]
  },
})

/** A reference to a numbered equation: shows "(n)", jumps there when clicked. */
export const EqRef = Node.create({
  name: 'eqRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes: () => ({
    target: {
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute('data-target'),
      renderHTML: (attrs: Record<string, unknown>) => ({ 'data-target': attrs.target }),
    },
  }),

  parseHTML: () => [{ tag: 'span[data-type="eq-ref"]' }],

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'eq-ref', class: 'eq-ref', contenteditable: 'false' })]
  },

  renderText: () => '(eq)',
})
