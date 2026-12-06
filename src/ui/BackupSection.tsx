import { useRef, useState } from 'react'
import { backupAllNotes, restoreBackup } from '../lib/backup'

/** Settings → Backup: all notes to one file, and back. */
export function BackupSection() {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const run = async (what: string, fn: () => Promise<string>) => {
    setBusy(true)
    setStatus(`${what}…`)
    try {
      setStatus(await fn())
    } catch (e) {
      setStatus(`${what} failed: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h3>Backup</h3>
      <div className="setting-row">
        <span>All notes in one file</span>
        <div className="seg">
          <button
            disabled={busy}
            onClick={() =>
              void run('Backing up', async () => ((await backupAllNotes((d, t) => setStatus(`Backing up… ${d} of ${t} notes`))) ? 'Backup saved.' : 'Not saved.'))
            }
          >
            Back up all notes…
          </button>
          <button disabled={busy} onClick={() => input.current?.click()}>
            Restore from a backup…
          </button>
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept=".marginalia-backup,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file)
            void run('Restoring', async () => {
              const r = await restoreBackup(file, (d, t) => setStatus(`Restoring… ${d} of ${t} notes`))
              return `Restored: ${r.added} note${r.added === 1 ? '' : 's'} added, ${r.merged} merged with the one${r.merged === 1 ? '' : 's'} already here.`
            })
        }}
      />
      <p className="setting-hint">
        {status || 'A backup has every note with its ink, pictures and folders. Restoring merges it in: notes you still have keep everything newer, deleted ones come back.'}
      </p>
    </section>
  )
}
