/**
 * The handwriting-to-LaTeX model: TexTeller 3 (Apache-2.0, OleehyO/TexTeller),
 * int8 ONNX export from onnx-community/TexTeller3-ONNX, pinned to one revision.
 *
 * Downloaded once (about 320 MB) from Hugging Face and kept in the browser's
 * Cache Storage, so recognition then works offline.
 */

export const MODEL_REVISION = 'ed90c6164810242882ca90863bb85697a76f4841'
const DEFAULT_BASE = `https://huggingface.co/onnx-community/TexTeller3-ONNX/resolve/${MODEL_REVISION}/`
export const CACHE_NAME = 'marginalia-hwmath-texteller3-int8'

export const MODEL_FILES = [
  { key: 'tokenizer', path: 'tokenizer.json', bytes: 1_441_000 },
  { key: 'encoder', path: 'onnx/encoder_model_int8.onnx', bytes: 88_188_694 },
  { key: 'decoder', path: 'onnx/decoder_model_merged_int8.onnx', bytes: 229_140_257 },
] as const

export type ModelFileKey = (typeof MODEL_FILES)[number]['key']
export const MODEL_BYTES = MODEL_FILES.reduce((n, f) => n + f.bytes, 0)

/** Where the files come from (tests can point this at a local copy). */
export function modelBase(): string {
  try {
    return localStorage.getItem('marginalia:hwmath:base') || DEFAULT_BASE
  } catch {
    return DEFAULT_BASE
  }
}

export const fileUrl = (base: string, path: string) => base.replace(/\/?$/, '/') + path
