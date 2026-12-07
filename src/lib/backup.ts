import * as Y from 'yjs'
import { saveFile } from '../export/save'
import { createFolder, createNote, getNote, indexReady, listFolders, listNotes, updateNote, withNoteDoc, type NoteMeta } from './notes'

/**
 * Back up all notes to one file, and restore from one.
 *
 * The file (.marginalia-backup, JSON) has every note's full state (text, ink,
 * pictures) and its details (title, folder…), plus the folders. Restoring
 * *merges*: a note that's still here gets anything from the backup it doesn't
 * have (nothing newer is lost, as when two devices sync); a note that isn't is
 * added back. So restoring the same backup twice changes nothing.
 */

interface BackupFile {
  format: 'marginalia-backup'
  version: 1
  createdAt: number
  folders: string[]
  notes: { meta: NoteMeta; state: string }[]
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/** Write every note into one backup file (a Save dialog in the apps, a download in the browser). */
export async function backupAllNotes(onProgress?: (done: number, total: number) => void): Promise<boolean> {
  await indexReady
  const notes = listNotes().filter((n) => !n.trashedAt)
  const out: BackupFile = { format: 'marginalia-backup', version: 1, createdAt: Date.now(), folders: listFolders(), notes: [] }
  let done = 0
  for (const meta of notes) {
    const state = await withNoteDoc(meta.id, (doc) => Y.encodeStateAsUpdate(doc))
    // Share links (with their keys) stay out of backups.
    const { share: _share, ...rest } = meta
    out.notes.push({ meta: rest as NoteMeta, state: toBase64(state) })
    onProgress?.(++done, notes.length)
  }
  const date = new Date().toISOString().slice(0, 10)
  return saveFile(`Marginalia backup ${date}.marginalia-backup`, JSON.stringify(out), { name: 'Marginalia backup', extensions: ['marginalia-backup'] })
}

/** Restore (merge) a backup file. Returns how many notes were added and updated. */
export async function restoreBackup(file: File, onProgress?: (done: number, total: number) => void): Promise<{ added: number; merged: number }> {
  const data = JSON.parse(await file.text()) as BackupFile
  if (data?.format !== 'marginalia-backup' || !Array.isArray(data.notes)) throw new Error('That isn’t a Marginalia backup file')
  await indexReady
  for (const f of data.folders ?? []) createFolder(f)
  let added = 0
  let merged = 0
  let done = 0
  for (const { meta, state } of data.notes) {
    const existing = getNote(meta.id)
    if (!existing) {
      const { seed: _seed, pristine: _p, ...rest } = meta
      createNote(rest)
      added++
    } else {
      if (existing.trashedAt) updateNote(meta.id, { trashedAt: undefined })
      merged++
    }
    await withNoteDoc(meta.id, (doc) => Y.applyUpdate(doc, fromBase64(state)))
    onProgress?.(++done, data.notes.length)
  }
  return { added, merged }
}
