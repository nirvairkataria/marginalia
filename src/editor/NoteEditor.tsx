import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import { useEffect, useRef } from 'react'
import type * as Y from 'yjs'
import { bindUndoEditor } from '../ink/undo'
import { getNote, SEARCH_TEXT_LIMIT, updateNote } from '../lib/notes'
import { ensureLanguageDatalist } from './codeBlock'
import { editorExtensions } from './extensions'
import type { LiveProvider } from '../collab/provider'
import { VIEWER } from '../lib/mode'
import { VIEWER_HTML, WELCOME_HTML } from './welcome'
import { templateHtml } from './templates'

function deriveTitle(editor: Editor): string {
  let title = ''
  editor.state.doc.descendants((node) => {
    if (title) return false
    if (node.isTextblock && node.textContent.trim()) {
      title = node.textContent.trim()
      return false
    }
    return true
  })
  return title.slice(0, 80) || 'Untitled'
}

export function NoteEditor({ noteId, ydoc, onReady, live, readOnly }: { noteId: string; ydoc: Y.Doc; onReady?: (editor: Editor | null) => void; live?: LiveProvider | null; readOnly?: boolean }) {
  const titleTimer = useRef<number | undefined>(undefined)
  const seeding = useRef(false)
  /** Title/search-text update waiting to run (run right away if the note is closed first). */
  const pendingMeta = useRef<(() => void) | null>(null)

  const editor = useEditor(
    {
      extensions: editorExtensions(ydoc, live),
      editable: !VIEWER && !readOnly,
      editorProps: { attributes: { class: 'prose', spellcheck: 'true' } },
      onCreate: ({ editor }) => {
        const meta = getNote(noteId)
        if (meta?.seed && editor.isEmpty) {
          seeding.current = true
          editor.commands.setContent(meta.seed === 'viewer' ? VIEWER_HTML : meta.seed.startsWith('template:') ? templateHtml(meta.seed.slice(9)) : WELCOME_HTML)
          seeding.current = false
        }
        if (meta?.seed) updateNote(noteId, { seed: undefined })
        if (editor.isEmpty && !VIEWER && !readOnly) editor.commands.focus('end')
      },
      onUpdate: ({ editor, transaction }) => {
        if (!transaction.docChanged) return
        // The first real edit makes an app-created note (the welcome note) "yours".
        const remote = transaction.getMeta(ySyncPluginKey)?.isChangeOrigin || transaction.getMeta('addToHistory') === false
        if (!seeding.current && !remote && getNote(noteId)?.pristine) updateNote(noteId, { pristine: false })
        window.clearTimeout(titleTimer.current)
        const flush = () => {
          pendingMeta.current = null
          updateNote(noteId, { title: deriveTitle(editor), text: editor.getText({ blockSeparator: '\n' }).slice(0, SEARCH_TEXT_LIMIT), updatedAt: Date.now() })
        }
        pendingMeta.current = flush
        titleTimer.current = window.setTimeout(flush, 400)
      },
    },
    [ydoc, noteId, live, readOnly],
  )

  useEffect(() => {
    onReady?.(editor)
    bindUndoEditor(editor)
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__marginaliaEditor = editor
    return () => {
      onReady?.(null)
      bindUndoEditor(null)
    }
  }, [editor, onReady])

  useEffect(() => {
    ensureLanguageDatalist()
    return () => {
      window.clearTimeout(titleTimer.current)
      pendingMeta.current?.()
    }
  }, [])

  return <EditorContent editor={editor} className="editor-host" />
}
