import { MODEL_BYTES } from './model'
import { downloadModel, removeModel, useModelState } from './recognizer'

/** Settings → Equations: the on-device handwriting model (download / remove). */
export function HandwritingSetting() {
  const s = useModelState()
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`
  return (
    <>
      <div className="setting-row">
        <span>Handwriting to maths</span>
        <div className="seg">
          {s.status === 'ready' ? (
            <button onClick={() => window.confirm('Remove the handwriting model from this device? You can download it again any time.') && void removeModel()}>
              Remove ({mb(MODEL_BYTES)})
            </button>
          ) : s.status === 'downloading' ? (
            <span className="setting-hint">
              Downloading… {mb(s.loaded)} of {mb(s.total)}
            </span>
          ) : (
            <button className="primary" onClick={() => void downloadModel().catch(() => {})}>
              Download ({mb(MODEL_BYTES)})
            </button>
          )}
        </div>
      </div>
      <p className="setting-hint">
        In an equation, press <strong>✎ Write</strong> and write the maths with your pen (or mouse / finger); it&rsquo;s turned into LaTeX as you write. Recognition
        runs on this device (no internet needed once downloaded) using the TexTeller model.{' '}
        {s.status === 'ready' ? 'Downloaded.' : s.status === 'error' ? `Last download failed: ${s.error}` : 'Needs a one-time download.'}
      </p>
    </>
  )
}
