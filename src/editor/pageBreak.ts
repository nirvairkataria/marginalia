import { mergeAttributes, Node } from '@tiptap/core'

/**
 * Page break: where a new page starts when the note is exported to PDF.
 * In the note it shows as a faint "page break" line (Settings → Show page
 * breaks: on, as a horizontal rule, or off). Insert with /pagebreak or /pb.
 */
export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  parseHTML: () => [{ tag: 'div[data-type="page-break"]' }],

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'page-break', class: 'page-break', contenteditable: 'false' }), ['span', {}, 'page break']]
  },

  addCommands() {
    return {
      setPageBreak:
        () =>
        ({ chain }) =>
          chain()
            .insertContent([{ type: this.name }, { type: 'paragraph' }])
            .run(),
    }
  },
})

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pageBreak: {
      /** Insert a page break (new page in PDF export) */
      setPageBreak: () => ReturnType
    }
  }
}
