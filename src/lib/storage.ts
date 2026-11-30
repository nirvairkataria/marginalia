import { useEffect, useState } from 'react'
import { isDesktop } from './library/backends'

/**
 * Web apps keep notes in the browser's storage (IndexedDB). Browsers may clear
 * a site's storage when the device runs low on space, unless the site's
 * storage is marked persistent. Ask for that at startup; installed apps and
 * sites you use often are normally granted it without a prompt.
 * (The desktop app stores its data like any program, and keeps the library folder.)
 */

export type StorageState = { persisted: boolean | null; usedMB: number | null; supported: boolean }

let requested: Promise<boolean> | null = null
export function requestPersistentStorage(): Promise<boolean> {
  if (isDesktop() || !navigator.storage?.persist) return Promise.resolve(true)
  requested ??= navigator.storage
    .persisted()
    .then((already) => already || navigator.storage.persist())
    .catch(() => false)
  return requested
}

export function useStorageState(): StorageState {
  const supported = !isDesktop() && !!navigator.storage?.persisted
  const [s, set] = useState<StorageState>({ persisted: null, usedMB: null, supported })
  useEffect(() => {
    if (!supported) return
    let alive = true
    void Promise.all([requestPersistentStorage(), navigator.storage.estimate?.().catch(() => null)]).then(([persisted, est]) => {
      if (alive) set({ persisted, usedMB: est?.usage != null ? Math.round(est.usage / 1e5) / 10 : null, supported })
    })
    return () => {
      alive = false
    }
  }, [supported])
  return s
}
