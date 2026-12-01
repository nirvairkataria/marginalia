/**
 * The handwriting-to-LaTeX model: TexTeller 3 (Apache-2.0, OleehyO/TexTeller),
 * int8 ONNX export from onnx-community/TexTeller3-ONNX, pinned to one revision.
 *
 * Downloaded once (200 to 320 MB, depending on the device) from Hugging Face
 * and kept in the browser's Cache Storage (the desktop app: its data folder),
 * so recognition then works offline.
 */

export const MODEL_REVISION = 'ed90c6164810242882ca90863bb85697a76f4841'
const DEFAULT_BASE = `https://huggingface.co/onnx-community/TexTeller3-ONNX/resolve/${MODEL_REVISION}/`
export const CACHE_NAME = 'marginalia-hwmath-texteller3-int8'

/**
 * Variants of the same network:
 *  - int8: for CPUs (the desktop app's native engine, and browsers without WebGPU);
 *  - q4f16 / q4: for graphics chips (WebGPU on tablets), 4-bit weights, with
 *    16-bit maths where the chip supports it (q4f16) or 32-bit (q4).
 * All three read handwriting equally well (37/40 exact on our CROHME sample).
 */
export type Variant = 'int8' | 'q4f16' | 'q4'

export interface ModelFile {
  key: 'tokenizer' | 'encoder' | 'decoder'
  path: string
  bytes: number
}

const TOKENIZER: ModelFile = { key: 'tokenizer', path: 'tokenizer.json', bytes: 1_441_000 }
const NETWORK: Record<Variant, [ModelFile, ModelFile]> = {
  int8: [
    { key: 'encoder', path: 'onnx/encoder_model_int8.onnx', bytes: 88_188_694 },
    { key: 'decoder', path: 'onnx/decoder_model_merged_int8.onnx', bytes: 229_140_257 },
  ],
  q4f16: [
    { key: 'encoder', path: 'onnx/encoder_model_q4f16.onnx', bytes: 49_751_260 },
    { key: 'decoder', path: 'onnx/decoder_model_merged_q4f16.onnx', bytes: 152_805_414 },
  ],
  q4: [
    { key: 'encoder', path: 'onnx/encoder_model_q4.onnx', bytes: 56_848_921 },
    { key: 'decoder', path: 'onnx/decoder_model_merged_q4.onnx', bytes: 199_229_979 },
  ],
}
export const VARIANTS = Object.keys(NETWORK) as Variant[]

export const modelFiles = (v: Variant): ModelFile[] => [TOKENIZER, ...NETWORK[v]]
export const modelBytes = (v: Variant) => modelFiles(v).reduce((n, f) => n + f.bytes, 0)

/** The CPU variant (desktop app, browsers without WebGPU). */
export const MODEL_FILES = modelFiles('int8')
export const MODEL_BYTES = modelBytes('int8')

/** Where the files come from (tests can point this at a local copy). */
export function modelBase(): string {
  try {
    return localStorage.getItem('marginalia:hwmath:base') || DEFAULT_BASE
  } catch {
    return DEFAULT_BASE
  }
}

export const fileUrl = (base: string, path: string) => base.replace(/\/?$/, '/') + path
