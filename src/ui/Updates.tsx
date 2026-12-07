import { useEffect, useState } from 'react'
import { isAndroidApp, isDesktop } from '../lib/library/backends'
import { checkForUpdates, installUpdate, setUpdateState, startUpdateChecks, useUpdates } from '../lib/updates'

/** Small bar at the bottom of the window when a new version is ready. */
export function UpdateBanner() {
  const s = useUpdates()
  const [dismissed, setDismissed] = useState('')
  useEffect(() => startUpdateChecks(), [])
  if (!(s.phase === 'available' || s.phase === 'installing') || dismissed === s.next) return null
  return (
    <div className="update-banner" role="status">
      <span>
        {s.phase === 'installing' ? (
          <>
            <span className="spinner" /> Updating to version {s.next}…
          </>
        ) : (
          <>A new version of Marginalia ({s.next}) is ready.</>
        )}
      </span>
      {s.phase === 'available' && (
        <div className="seg">
          <button className="primary" onClick={() => void installUpdate()}>
            {isAndroidApp() ? 'Download' : 'Restart to update'}
          </button>
          <button onClick={() => setDismissed(s.next)}>Later</button>
        </div>
      )}
    </div>
  )
}

/** Settings → About */
export function AboutSection() {
  const s = useUpdates()
  const current = s.current
  useEffect(() => {
    if ((isDesktop() || isAndroidApp()) && !current) void import('@tauri-apps/api/app').then(({ getVersion }) => getVersion().then((v) => setUpdateState({ current: v })))
  }, [current])
  if (!isDesktop() && !isAndroidApp()) return null
  return (
    <section>
      <h3>About</h3>
      <div className="setting-row">
        <span>Marginalia {s.current || '…'}</span>
        <div className="seg">
          {s.phase === 'available' ? (
            <button className="primary" onClick={() => void installUpdate()}>
              {isAndroidApp() ? `Download version ${s.next}` : `Restart to update to ${s.next}`}
            </button>
          ) : (
            <button disabled={s.phase === 'checking' || s.phase === 'installing'} onClick={() => void checkForUpdates(true)}>
              {s.phase === 'checking' ? 'Checking…' : 'Check for updates'}
            </button>
          )}
        </div>
      </div>
      {s.phase === 'none' && <p className="setting-hint">You have the latest version.</p>}
      {s.phase === 'error' && <p className="setting-hint">Couldn&rsquo;t check for updates: {s.error}</p>}
      <p className="setting-hint">New versions are checked for automatically when the app starts. Your notes are kept when updating.</p>
    </section>
  )
}
