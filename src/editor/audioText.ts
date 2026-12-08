import { Mark, mergeAttributes } from '@tiptap/core'
import type { Node as PMNode, Mark as PMMark } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { getSettings, subscribeSettings } from '../lib/settings'
import { getAudioState, notYetWritten, onAudioChange, playFrom, recordingStamp } from '../audio/recordings'

/**
 * Typed text linked to an audio recording, like ink: each word typed while
 * recording remembers when it was typed (an invisible mark). While the
 * recording plays, text typed later is faded; in "tap to hear" mode,
 * clicking a word plays from just before it was typed.
 */

const NAME = 'recStamp'
const key = new PluginKey<DecorationSet>('audioText')

type Stamp = { rec: string; t: number }

function stampOf(marks: readonly PMMark[]): Stamp | null {
  const m = marks.find((x) => x.type.name === NAME)
  return m ? { rec: m.attrs.rec as string, t: m.attrs.t as number } : null
}

/** Faded text while a recording plays. */
function fades(doc: PMNode): DecorationSet {
  if (!getAudioState().playing || getSettings().audioFade === false) return DecorationSet.empty
  const decos: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isText) return true
    const s = stampOf(node.marks)
    if (s && notYetWritten({ id: s.rec, t: s.t })) decos.push(Decoration.inline(pos, pos + node.nodeSize, { class: 'rec-later' }))
    return false
  })
  return DecorationSet.create(doc, decos)
}

export const RecStamp = Mark.create<{ doc: Y.Doc | null }>({
  name: NAME,
  inclusive: false,
  spanning: false,
  addOptions: () => ({ doc: null }),

  addAttributes() {
    return {
      rec: { default: null, parseHTML: (el) => el.getAttribute('data-rec'), renderHTML: (a) => (a.rec ? { 'data-rec': a.rec } : {}) },
      t: { default: 0, parseHTML: (el) => Number(el.getAttribute('data-rec-t')) || 0, renderHTML: (a) => ({ 'data-rec-t': String(Math.round(a.t)) }) },
    }
  },
  parseHTML: () => [{ tag: 'span[data-rec]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { class: 'rec-text' }), 0],

  addProseMirrorPlugins() {
    const ydoc = this.options.doc
    const type = this.type
    if (!ydoc) return []
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => fades(state.doc),
          apply: (tr, value, _old, state) => (tr.getMeta(key) || (tr.docChanged && getAudioState().playing) ? fades(state.doc) : value.map(tr.mapping, tr.doc)),
        },
        props: {
          decorations: (state) => key.getState(state),
          handleClick: (view, pos) => {
            if (!getAudioState().tapToHear) return false
            const $pos = view.state.doc.resolve(pos)
            const s = stampOf($pos.nodeAfter?.marks ?? []) ?? stampOf($pos.nodeBefore?.marks ?? [])
            if (!s) return false
            void playFrom(ydoc, s.rec, s.t)
            return false // the caret still goes where you clicked
          },
        },
        // Text typed (or pasted) while recording gets the moment it was typed.
        appendTransaction: (trs: readonly Transaction[], _old, state) => {
          if (!recordingStamp(ydoc)) return null
          const local = trs.filter((tr) => tr.docChanged && !tr.getMeta(ySyncPluginKey)?.isChangeOrigin && tr.getMeta('addToHistory') !== false)
          if (!local.length) return null
          // Inserted ranges, mapped to the final document.
          const ranges: [number, number][] = []
          for (const tr of trs) {
            for (const r of ranges) {
              r[0] = tr.mapping.map(r[0], -1)
              r[1] = tr.mapping.map(r[1], 1)
            }
            if (!local.includes(tr)) continue
            tr.mapping.maps.forEach((map, i) => {
              map.forEach((_a, _b, from, to) => {
                if (to <= from) return
                let f = from
                let t = to
                for (const later of tr.mapping.maps.slice(i + 1)) {
                  f = later.map(f, -1)
                  t = later.map(t, 1)
                }
                ranges.push([f, t])
              })
            })
          }
          const out = state.tr
          for (const [from, to] of ranges) {
            const end = Math.min(to, state.doc.content.size)
            if (end <= from) continue
            state.doc.nodesBetween(from, end, (node, pos) => {
              if (!node.isText || !node.text) return true
              const a = Math.max(from, pos)
              const b = Math.min(end, pos + node.nodeSize)
              if (b <= a || stampOf(node.marks)) return false
              // Carry on the word being typed; a new word gets a new moment.
              const $a = state.doc.resolve(a)
              const prev = $a.nodeBefore
              const prevChar = prev?.isText ? (prev.text ?? '').slice(-1) : ''
              const stamp = recordingStamp(ydoc)!
              const prevStamp = prevChar && !/\s/.test(prevChar) ? stampOf(prev!.marks) : null
              const s = prevStamp && prevStamp.rec === stamp.id ? prevStamp : { rec: stamp.id, t: stamp.t }
              out.addMark(a, b, type.create(s))
              return false
            })
          }
          return out.docChanged ? out : null
        },
        // Playback moved: refresh the fading (about 10 times a second).
        view: (view) => {
          let last = ''
          const off = onAudioChange(() => {
            const a = getAudioState()
            const k = a.playing ? `${a.playing.id}:${Math.round(a.time / 100)}` : ''
            if (k === last) return
            last = k
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false))
          })
          // Fading switched on or off.
          let fade = getSettings().audioFade
          const offSettings = subscribeSettings(() => {
            if (getSettings().audioFade === fade) return
            fade = getSettings().audioFade
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false))
          })
          return {
            destroy: () => {
              off()
              offSettings()
            },
          }
        },
      }),
    ]
  },
})
