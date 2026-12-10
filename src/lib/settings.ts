import { useSyncExternalStore } from 'react'
import type { ToolPreset } from '../ink/types'

/**
 * App settings, persisted per device in localStorage. (Tool presets could move
 * into a synced Yjs doc later so they follow you between devices.)
 */

export type ThemeSetting = 'system' | 'light' | 'dark'
export type ToolbarPosition = 'top' | 'bottom' | 'left' | 'right'
/** What holding a pen side button does. 'none' leaves it to Windows (right-click). */
export type PenButtonAction = 'eraser' | 'lasso' | 'highlighter' | 'none'

export interface SiteSettings {
  title: string
  /** Where published pages go */
  target: 'github' | 'folder'
  /** GitHub: owner/name */
  repo: string
  branch: string
  /** Public address of the site, e.g. https://you.github.io/notes/ */
  baseUrl: string
  /** Desktop: folder to write the site into */
  folder?: string
}

export interface CollabSettings {
  /** Address of your relay (a Cloudflare Worker), e.g. marginalia-relay.you.workers.dev */
  server: string
  /** Shown to the people you share with, next to your cursor */
  name: string
  color: string
}

const CURSOR_COLORS = ['#e8590c', '#1c7ed6', '#2f9e44', '#c2255c', '#7048e8', '#0c8599', '#e67700']

/** Colour presets: ink (pens, lasso menu), highlight (highlighters, text highlight), text (text colour). */
export type PaletteKind = 'ink' | 'highlight' | 'text'
export const DEFAULT_PALETTES: Record<PaletteKind, string[]> = {
  ink: ['#1d232b', '#5b6573', '#ffffff', '#d0312d', '#e8702a', '#f2b705', '#2e9e4f', '#14917f', '#1f5fbf', '#6b3fd4', '#c2389b', '#8a5a2b'],
  highlight: ['#ffd400', '#ff9f1c', '#7ee081', '#5ad1f5', '#ff7eb6', '#b69cff'],
  text: ['#1d232b', '#5b6573', '#d0312d', '#e8590c', '#e6a700', '#2f9e44', '#0c8599', '#1f5fbf', '#7048e8', '#c2255c'],
}

export interface Settings {
  theme: ThemeSetting
  /** 'latex': raw LaTeX box front and centre. 'visual': Word-style typing, LaTeX hidden. */
  mathInput: 'latex' | 'visual'
  /** How page breaks show in the note: the "page break" line, a plain rule, or hidden. */
  showPageBreaks: 'on' | 'rule' | 'off'
  /** Show the note as sheets of paper ('off': one long page). */
  pageView: 'off' | 'letter' | 'legal' | 'a4' | 'a5' | 'tabloid'
  /** Read handwritten words so search finds them (needs the model) */
  inkSearch: boolean
  /** Microphone for audio recordings (null = the system's default). The name finds it again if its id changes. */
  microphone: { id: string; label: string } | null
  /** While a recording plays, fade ink and text written later in it (they fill in as you listen). */
  audioFade: boolean
  /** Pasting text with LaTeX in it: ask, or always paste as equations / as plain text. */
  pasteLatex: 'ask' | 'latex' | 'text'
  /**
   * What the pen does while the text tool is selected: 'write' lets Windows turn
   * handwriting into typed text (and the pen selects text like a mouse);
   * 'ink' draws with the last-used pen.
   */
  penInTextMode: 'write' | 'ink'
  /** Fingers draw (instead of scrolling) while an ink tool is selected. */
  touchDraws: boolean
  /** Invert ink lightness in dark mode so black ink stays readable. */
  adaptInkToDark: boolean
  toolbarPosition: ToolbarPosition
  /** Main (lower) side button */
  penButton1: PenButtonAction
  /** Second (upper) side button, on pens that have one */
  penButton2: PenButtonAction
  /** The pen's eraser signal: the back end, or a button the pen sends as "eraser". 'none' = behave like the tip. */
  penEraser: PenButtonAction
  /** Pen and touch gestures (Settings → Pen & touch → Gestures). */
  gestures: { circleSelect: boolean; scratchErase: boolean; holdShape: boolean; touchUndo: boolean; mathWrite: boolean }
  tools: ToolPreset[]
  site: SiteSettings
  collab: CollabSettings
  /** Your colour presets (missing kinds use the defaults). */
  palettes?: Partial<Record<PaletteKind, string[]>>
  /** null = text tool */
  activeToolId: string | null
  /** Tool used when a pen touches down while the text tool is active */
  lastInkToolId: string | null
}

const preset = (p: Partial<ToolPreset> & Pick<ToolPreset, 'id' | 'kind' | 'name'>): ToolPreset => ({
  color: '#1d232b',
  width: 2.5,
  opacity: 1,
  penType: 'ballpoint',
  pressure: true,
  eraserMode: 'stroke',
  ...p,
})

export const DEFAULT_TOOLS: ToolPreset[] = [
  preset({ id: 'pen-black', kind: 'pen', name: 'Ballpoint', color: '#1d232b', width: 2.5 }),
  preset({ id: 'pen-blue', kind: 'pen', name: 'Fountain', color: '#1f5fbf', width: 3, penType: 'fountain' }),
  preset({ id: 'pen-red', kind: 'pen', name: 'Red pen', color: '#d0312d', width: 2.5 }),
  preset({ id: 'hl-yellow', kind: 'highlighter', name: 'Highlighter', color: '#ffd400', width: 18, opacity: 0.4, penType: 'marker', pressure: false }),
  preset({ id: 'eraser', kind: 'eraser', name: 'Eraser', width: 16, eraserMode: 'stroke' }),
  preset({ id: 'lasso', kind: 'lasso', name: 'Lasso' }),
]

const DEFAULTS: Settings = {
  theme: 'system',
  mathInput: 'latex',
  pasteLatex: 'ask',
  showPageBreaks: 'on',
  pageView: 'off',
  inkSearch: false,
  microphone: null,
  audioFade: true,
  penInTextMode: 'write',
  touchDraws: false,
  adaptInkToDark: true,
  toolbarPosition: 'top',
  penButton1: 'eraser',
  penButton2: 'lasso',
  penEraser: 'eraser',
  gestures: { circleSelect: true, scratchErase: true, holdShape: true, touchUndo: true, mathWrite: true },
  tools: DEFAULT_TOOLS,
  site: { title: 'My notes', target: 'github', repo: '', branch: 'main', baseUrl: '' },
  collab: { server: '', name: '', color: CURSOR_COLORS[Math.floor(Math.random() * CURSOR_COLORS.length)] },
  activeToolId: null,
  lastInkToolId: 'pen-black',
}

const KEY = 'marginalia:settings'

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) }
  } catch {
    /* unavailable or corrupt: use defaults */
  }
  return DEFAULTS
}

let current = load()
const listeners = new Set<() => void>()

export function paletteOf(kind: PaletteKind, s: Settings = current): string[] {
  return s.palettes?.[kind] ?? DEFAULT_PALETTES[kind]
}

export function setPalette(kind: PaletteKind, colors: string[] | null) {
  updateSettings((cur) => {
    const next = { ...(cur.palettes ?? {}) }
    if (colors) next[kind] = colors
    else delete next[kind]
    return { palettes: next }
  })
}

export function getSettings(): Settings {
  return current
}

export function updateSettings(patch: Partial<Settings> | ((s: Settings) => Partial<Settings>)) {
  const p = typeof patch === 'function' ? patch(current) : patch
  current = { ...current, ...p }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    /* not persisted this time */
  }
  applyTheme()
  listeners.forEach((l) => l())
}

export function subscribeSettings(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings)
}

const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

export function isDark(): boolean {
  if (current.theme === 'system') return darkQuery?.matches ?? false
  return current.theme === 'dark'
}

function applyTheme() {
  const root = document.documentElement
  if (current.theme === 'system') root.removeAttribute('data-theme')
  else root.dataset.theme = current.theme
}

applyTheme()
darkQuery?.addEventListener('change', () => listeners.forEach((l) => l()))

export function activeTool(s: Settings = current): ToolPreset | null {
  return s.tools.find((t) => t.id === s.activeToolId) ?? null
}

export function newToolId() {
  return `tool-${crypto.randomUUID().slice(0, 8)}`
}
