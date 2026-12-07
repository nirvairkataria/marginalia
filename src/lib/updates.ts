import { useSyncExternalStore } from 'react'
import { isAndroidApp, isDesktop } from './library/backends'
import { flushLibraryNow } from './library/sync'

/**
 * Desktop auto-update. CI publishes every build of main to the "latest"
 * GitHub release with a signed updater manifest (latest.json). The app checks
 * it shortly after starting and every few hours, and offers to restart into
 * the new version. Signatures are verified against the public key built into
 * the app, so only builds signed with your key can be installed.
 *
 * Android app: it can't install itself, so it checks the same release for a
 * newer APK and offers to download it (Android then installs it over the app,
 * keeping your notes, since every APK is signed with the same key).
 */

const REPO = 'nirvairkataria/marginalia'
const usesUpdates = () => isDesktop() || isAndroidApp()

/** 0.1.104 > 0.1.98 */
function newer(a: string, b: string) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}
let androidApk = ''

async function checkAndroid(manual: boolean) {
  const { getVersion } = await import('@tauri-apps/api/app')
  const current = await getVersion()
  setUpdateState({ current })
  if (manual) setUpdateState({ phase: 'checking', error: '' })
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/latest`, { headers: { Accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const release = (await res.json()) as { assets: { name: string; browser_download_url: string }[] }
  const apk = release.assets.find((a) => /^Marginalia_[\d.]+_android\.apk$/.test(a.name))
  const version = apk?.name.match(/^Marginalia_([\d.]+)_android\.apk$/)?.[1]
  if (apk && version && newer(version, current)) {
    androidApk = apk.browser_download_url
    setUpdateState({ phase: 'available', next: version, error: '' })
  } else if (manual) setUpdateState({ phase: 'none' })
}

type Phase = 'idle' | 'checking' | 'available' | 'installing' | 'none' | 'error'

interface UpdateState {
  phase: Phase
  current: string
  next: string
  error: string
}

let state: UpdateState = { phase: 'idle', current: '', next: '', error: '' }
const listeners = new Set<() => void>()
export const setUpdateState = (p: Partial<UpdateState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}

export function useUpdates(): UpdateState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => state,
  )
}

type Update = Awaited<ReturnType<typeof import('@tauri-apps/plugin-updater').check>>
let pending: Update = null

export async function checkForUpdates(manual = false): Promise<void> {
  if (!usesUpdates() || state.phase === 'checking' || state.phase === 'installing') return
  try {
    if (isAndroidApp()) return await checkAndroid(manual)
    const { getVersion } = await import('@tauri-apps/api/app')
    setUpdateState({ current: await getVersion() })
    if (manual) setUpdateState({ phase: 'checking', error: '' })
    const { check } = await import('@tauri-apps/plugin-updater')
    pending = await check()
    if (pending) setUpdateState({ phase: 'available', next: pending.version, error: '' })
    else if (manual) setUpdateState({ phase: 'none' })
  } catch (e) {
    // Quietly ignore automatic checks that fail (offline, no update published yet…).
    if (manual) setUpdateState({ phase: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

export async function installUpdate() {
  if (isAndroidApp()) {
    // The browser downloads it; opening the download installs it over this version.
    if (androidApk) await (await import('@tauri-apps/plugin-opener')).openUrl(androidApk)
    return
  }
  if (!pending) return
  setUpdateState({ phase: 'installing' })
  try {
    // Notes are saved in the app as you type; also write anything pending to the library folder.
    await flushLibraryNow().catch(() => {})
    await pending.downloadAndInstall()
    // Windows closes the app to run the installer, which reopens it. Elsewhere, restart here.
    const { relaunch } = await import('@tauri-apps/plugin-process')
    await relaunch()
  } catch (e) {
    setUpdateState({ phase: 'error', error: e instanceof Error ? e.message : String(e) })
  }
}

let started = false
export function startUpdateChecks() {
  if (started || !usesUpdates() || import.meta.env.DEV) return
  started = true
  window.setTimeout(() => void checkForUpdates(), 8000)
  window.setInterval(() => void checkForUpdates(), 6 * 3600 * 1000)
}

