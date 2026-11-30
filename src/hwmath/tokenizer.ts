/**
 * Decoder for the recogniser's tokenizer (byte-level BPE, like GPT-2 / RoBERTa):
 * token ids -> LaTeX text. Mirrors Hugging Face `tokenizers` decode(skip_special_tokens).
 */

/** GPT-2's reversible byte <-> printable-character table. */
function byteDecoder(): Map<string, number> {
  const bs: number[] = []
  for (let b = 33; b <= 126; b++) bs.push(b)
  for (let b = 161; b <= 172; b++) bs.push(b)
  for (let b = 174; b <= 255; b++) bs.push(b)
  const cs = bs.slice()
  let n = 0
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b)
      cs.push(256 + n++)
    }
  }
  const m = new Map<string, number>()
  bs.forEach((b, i) => m.set(String.fromCharCode(cs[i]), b))
  return m
}

export interface TokenizerData {
  model: { vocab: Record<string, number> }
  added_tokens: { id: number; content: string; special: boolean }[]
}

export class LatexTokenizer {
  private vocab: string[] = []
  private added = new Map<number, { content: string; special: boolean }>()
  private bytes = byteDecoder()
  private utf8 = new TextDecoder('utf-8')

  constructor(data: TokenizerData) {
    for (const [tok, id] of Object.entries(data.model.vocab)) this.vocab[id] = tok
    for (const a of data.added_tokens) this.added.set(a.id, { content: a.content, special: a.special })
  }

  decode(ids: number[]): string {
    let out = ''
    let pending: number[] = []
    const flush = () => {
      if (pending.length) out += this.utf8.decode(new Uint8Array(pending))
      pending = []
    }
    for (const id of ids) {
      const added = this.added.get(id)
      if (added) {
        if (added.special) continue
        flush()
        out += added.content
        continue
      }
      const tok = this.vocab[id]
      if (tok === undefined) continue
      for (const ch of tok) {
        const b = this.bytes.get(ch)
        if (b !== undefined) pending.push(b)
      }
    }
    flush()
    return out.trim()
  }
}
