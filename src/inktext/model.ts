/**
 * The handwriting-to-text model (for searching handwritten notes): TrOCR small,
 * handwritten (Microsoft, MIT licence), int8 ONNX from Xenova/trocr-small-handwritten,
 * pinned to one revision. About 68 MB, downloaded once on request, then kept in
 * Cache Storage (works offline).
 */
export const REVISION = '02bea33ca09a70e2e2d91140a7e6e1a729606a5b'
export const BASE = `https://huggingface.co/Xenova/trocr-small-handwritten/resolve/${REVISION}/`
export const CACHE = 'marginalia-inktext-trocr-small-q8'
export const FILES = [
  { path: 'tokenizer.json', bytes: 4_494_727 },
  { path: 'onnx/encoder_model_quantized.onnx', bytes: 23_082_942 },
  { path: 'onnx/decoder_model_merged_quantized.onnx', bytes: 40_527_613 },
]
export const TOTAL_BYTES = FILES.reduce((n, f) => n + f.bytes, 0)

/** Tests can point this at a local copy. */
export function modelBase(): string {
  try {
    return localStorage.getItem('marginalia:inktext:base') || BASE
  } catch {
    return BASE
  }
}
