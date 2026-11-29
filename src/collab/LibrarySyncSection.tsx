import qrcode from 'qrcode-generator'
import { useMemo, useState } from 'react'
import { VIEWER } from '../lib/mode'
import { useSettings } from '../lib/settings'
import { disableLibrarySync, enableLibrarySync, joinLibrary, libraryLink, useLibrarySync } from './library'

function Qr({ text }: { text: string }) {
  const svg = useMemo(() => {
    const q = qrcode(0, 'L')
    q.addData(text)
    q.make()
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
  }, [text])
  // eslint-disable-next-line react/no-danger
  return <div className="library-qr" dangerouslySetInnerHTML={{ __html: svg }} />
}

/** Settings → Sync my library */
export function LibrarySyncSection() {
  const s = useLibrarySync()
  const settings = useSettings()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showLink, setShowLink] = useState(false)
  const [copied, setCopied] = useState(false)
  const [openAs, setOpenAs] = useState<'editor' | 'viewer'>('editor')

  const run = async (fn: () => Promise<unknown> | unknown) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const join = () =>
    run(async () => {
      const link = window.prompt('Paste the library link from your other device (Settings → Sync my library → Add a device):')
      if (link?.trim()) await joinLibrary(link)
    })

  const link = s.on ? libraryLink(openAs) : null
  const status =
    s.status === 'online'
      ? `Synced${s.pending ? `, ${s.pending} note${s.pending === 1 ? '' : 's'} catching up` : ''}${s.devices.length ? ` · also open on: ${s.devices.join(', ')}` : ''}`
      : s.status === 'connecting'
        ? 'Connecting…'
        : s.status === 'error'
          ? s.error || 'Error'
          : 'Offline: changes are kept and sync when you’re back online'

  return (
    <section>
      <h3>Sync my library</h3>
      {!s.on ? (
        <>
          <p className="setting-hint">
            {VIEWER
              ? 'Show all the notes from your computer here, kept up to date live. On your computer, open Settings → Sync my library → Add a device, then scan the code with this device’s camera or paste the link.'
              : 'Keep all your notes and folders the same on all your devices (another PC, your tablet, your phone), live and end-to-end encrypted, through your relay. Works offline and merges when you reconnect.'}
          </p>
          {error && <p className="share-error">{error}</p>}
          <div className="seg">
            {!VIEWER && (
              <button className="primary" disabled={busy || !settings.collab.server.trim()} onClick={() => run(enableLibrarySync)} title={settings.collab.server.trim() ? '' : 'Set the relay address first'}>
                Turn on
              </button>
            )}
            <button disabled={busy} onClick={join}>
              Link to my library…
            </button>
          </div>
          {!VIEWER && !settings.collab.server.trim() && <p className="setting-hint">Needs your relay address (above).</p>}
        </>
      ) : (
        <>
          <div className="setting-row">
            <span>
              <span className={`live-dot ${s.status}`} style={{ display: 'inline-block', marginRight: 6 }} />
              {status}
            </span>
          </div>
          {error && <p className="share-error">{error}</p>}
          <div className="seg">
            {!VIEWER && <button onClick={() => setShowLink((v) => !v)}>{showLink ? 'Hide' : 'Add a device…'}</button>}
            <button
              onClick={() => window.confirm('Stop syncing your library on this device? Your notes stay here and on your other devices.') && disableLibrarySync()}
            >
              Turn off on this device
            </button>
          </div>
          {showLink && link && (
            <div className="library-add">
              <Qr text={link} />
              <div>
                <div className="seg" role="radiogroup" aria-label="Open on the other device as">
                  <button role="radio" aria-checked={openAs === 'editor'} className={openAs === 'editor' ? 'active' : ''} onClick={() => setOpenAs('editor')}>
                    Tablet: editor
                  </button>
                  <button role="radio" aria-checked={openAs === 'viewer'} className={openAs === 'viewer' ? 'active' : ''} onClick={() => setOpenAs('viewer')}>
                    Phone: viewer
                  </button>
                </div>
                <p className="setting-hint">
                  <strong>Tablet or phone:</strong> scan this code with the camera, open the link in Chrome, then install it (⋮ → <em>Add to home screen</em>).{' '}
                  {openAs === 'editor' ? 'It opens the full editor (S Pen, typing, everything), synced.' : 'It opens the read-only viewer, synced.'}{' '}
                  <strong>Another PC:</strong> copy the link and paste it in Marginalia there (Settings → Sync my library → <em>Link to my library…</em>).
                </p>
                <div className="seg">
                  <button
                    className="primary"
                    onClick={async () => {
                      await navigator.clipboard.writeText(link)
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), 1500)
                    }}
                  >
                    {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
                <p className="setting-hint">This link opens your whole library: keep it to yourself, like a password.</p>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
