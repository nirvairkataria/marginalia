import { useEffect, useRef, useState } from 'react'
import type { NoteMeta } from '../lib/notes'
import { useSettings } from '../lib/settings'
import { startSharing, stopSharing, useLiveState } from './live'
import { shareLink } from './link'
import type { LiveProvider } from './provider'

function CopyLink({ label, hint, url }: { label: string; hint: string; url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div>
      <strong>{label}</strong>
      <div className="share-link">
        <input readOnly value={url} onFocus={(e) => e.target.select()} aria-label={label} />
        <div className="seg">
          <button
            className="primary"
            onClick={async () => {
              await navigator.clipboard.writeText(url)
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <p className="setting-hint">{hint}</p>
    </div>
  )
}

/** Share the open note live: links, who's here, stop sharing. */
export function ShareDialog({ open, onClose, note, live, onOpenSettings }: { open: boolean; onClose: () => void; note: NoteMeta | undefined; live: LiveProvider | null; onOpenSettings: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const settings = useSettings()
  const state = useLiveState(live)
  const [error, setError] = useState('')
  const [deleteRemote, setDeleteRemote] = useState(true)

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      setError('')
      d.showModal()
    }
    if (!open && d.open) d.close()
  }, [open])

  const share = note?.share
  const configured = !!settings.collab.server.trim()
  const owner = !!share?.token

  return (
    <dialog ref={ref} className="settings share-dialog" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="settings-body">
        <header>
          <h2>Share live</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>

        {!share && !configured && (
          <section>
            <p>
              Live sharing goes through your own free relay on Cloudflare. It takes about five minutes to set up once; see <code>docs/COLLABORATION.md</code>{' '}
              in the Marginalia repository. Then enter its address in Settings.
            </p>
            <p className="setting-hint">Until then, you can share notes through a shared OneDrive folder (see Settings → Library folder).</p>
            <div className="share-actions seg">
              <button className="primary" onClick={onOpenSettings}>
                Open Settings
              </button>
            </div>
          </section>
        )}

        {!share && configured && note && (
          <section>
            <p>
              Anyone with the link can see <strong>{note.title}</strong> and, with the edit link, change it with you in real time: text, maths, graphs and ink.
              Everything is encrypted on your device; the key is part of the link, so the relay can&rsquo;t read your notes.
            </p>
            {!settings.collab.name.trim() && (
              <p className="setting-hint">
                Tip: set your name in Settings so others see who&rsquo;s typing.
              </p>
            )}
            {error && <p className="share-error">{error}</p>}
            <div className="share-actions seg">
              <button
                className="primary"
                onClick={() => {
                  try {
                    startSharing(note.id)
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e))
                  }
                }}
              >
                Start sharing
              </button>
            </div>
          </section>
        )}

        {share && note && (
          <>
            <section>
              <h3>Links</h3>
              {owner && <CopyLink label="Can edit" hint="Send this to people you want to write with you. It opens the editor in any browser (tablets too); in the desktop app, paste it with ⇄." url={shareLink(share, true)} />}
              <CopyLink
                label="Can view"
                hint="Opens in the Marginalia Viewer (phones too) and updates live, but can’t change the note."
                url={shareLink(share, false)}
              />
              <p className="setting-hint">
                In the desktop app, paste a link with the <strong>⇄</strong> button next to <em>New note</em>. Anyone with a link can pass it on, so share it
                only with people you trust.
              </p>
            </section>
            <section>
              <h3>Here now</h3>
              {state.status === 'online' ? (
                state.peers.length ? (
                  <div className="share-people">
                    {state.peers.map((p) => (
                      <span key={p.clientId} className="share-person">
                        <span className="live-dot" style={{ background: p.color }} /> {p.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="setting-hint">Just you. Edits are saved on the relay, so people who open the link later get them.</p>
                )
              ) : (
                <p className="setting-hint">
                  {state.status === 'error' ? state.error : 'Not connected. Your edits are kept here and sent when you’re back online.'}
                </p>
              )}
              {!state.canWrite && state.status === 'online' && <p className="setting-hint">You have a view-only link for this note.</p>}
            </section>
            <section>
              <h3>Stop sharing</h3>
              {owner && (
                <label className="setting-toggle">
                  <input type="checkbox" checked={deleteRemote} onChange={(e) => setDeleteRemote(e.target.checked)} />
                  <span>
                    <strong>Also delete the shared copy</strong>
                    <small>Disconnects everyone and makes the links stop working. Everyone keeps the copy they already have.</small>
                  </span>
                </label>
              )}
              <div className="share-actions seg">
                <button
                  onClick={async () => {
                    if (!window.confirm(owner && deleteRemote ? 'Stop sharing and delete the shared copy? The links will stop working.' : 'Stop syncing this note live on this device? You keep your copy.')) return
                    await stopSharing(note.id, live, owner && deleteRemote)
                    onClose()
                  }}
                >
                  Stop sharing
                </button>
              </div>
            </section>
          </>
        )}
      </div>
    </dialog>
  )
}
