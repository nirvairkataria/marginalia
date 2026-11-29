import { unzipSync } from 'fflate'
import * as Y from 'yjs'
import { decodeNoteFile, folderOf } from './library/format'
import { createNote, deleteNote, getNote, listNotes, updateNote, withNoteDoc } from './notes'

/**
 * Open `.marginalia` note files (or a .zip of the library folder) without a
 * library connection, e.g. on a phone from the OneDrive app. Notes are merged
 * into the local copy, so opening newer files later updates them.
 */

export const NOTE_FILE_ACCEPT = '.marginalia,.zip,application/zip,application/octet-stream'

interface Entry {
  path: string
  bytes: Uint8Array
}

async function entriesOf(files: File[]): Promise<Entry[]> {
  const out: Entry[] = []
  for (const f of files) {
    const bytes = new Uint8Array(await f.arrayBuffer())
    if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
      const unzipped = unzipSync(bytes)
      for (const [path, data] of Object.entries(unzipped)) {
        if (!path.endsWith('.marginalia') || path.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')) continue
        out.push({ path, bytes: data })
      }
    } else out.push({ path: f.webkitRelativePath || f.name, bytes })
  }
  return out
}

/** Strip a common top folder from zip paths (zips of "Marginalia/…" shouldn't create a "Marginalia" folder). */
function stripCommonRoot(entries: Entry[]): Entry[] {
  const firsts = new Set(entries.map((e) => (e.path.includes('/') ? e.path.split('/')[0] : '')))
  if (firsts.size !== 1 || firsts.has('')) return entries
  return entries.map((e) => ({ ...e, path: e.path.slice(e.path.indexOf('/') + 1) }))
}

export async function openNoteFiles(files: File[]): Promise<{ added: number; updated: number; skipped: number; lastId: string | null }> {
  const entries = stripCommonRoot(await entriesOf(files))
  let added = 0
  let updated = 0
  let skipped = 0
  let lastId: string | null = null
  for (const e of entries) {
    const parsed = decodeNoteFile(e.bytes)
    if (!parsed) {
      skipped++
      continue
    }
    const { header, update } = parsed
    const folder = header.folder ?? folderOf(e.path)
    if (!getNote(header.id)) {
      createNote({ id: header.id, title: header.title, createdAt: header.createdAt, updatedAt: header.updatedAt, folder, text: header.text, ...(header.share ? { share: header.share } : {}) })
      added++
    } else {
      updateNote(header.id, { title: header.title, updatedAt: Math.max(header.updatedAt, getNote(header.id)!.updatedAt), folder, text: header.text, ...(header.share && !getNote(header.id)!.share ? { share: header.share } : {}) })
      updated++
    }
    await withNoteDoc(header.id, (doc) => Y.applyUpdate(doc, update, 'marginalia-library'))
    lastId = header.id
  }
  // The viewer's how-to note has done its job once real notes arrive.
  if (added) for (const n of listNotes()) if (n.seed === undefined && n.pristine && n.title === 'Marginalia Viewer') await deleteNote(n.id)
  return { added, updated, skipped, lastId }
}
