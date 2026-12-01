import { MODEL_BYTES } from './model'
import { useEffect, useState } from 'react'
import { downloadModel, engine, OFFERS_ALTERNATIVES, onEngineChange, removeModel, useModelState } from './recognizer'

/** Settings → Equations: the on-device handwriting model (download / remove). */
export function HandwritingSetting() {
  const s = useModelState()
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`
  const [, bump] = useState(0)
  useEffect(() => {
    const off = onEngineChange(() => bump((n) => n + 1))
    return () => {
      off()
    }
  }, [])
  const single = (() => {
    try {
      return localStorage.getItem('marginalia:hwmath:threads') === '1'
    } catch {
      return false
    }
  })()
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
        In an equation, press <strong>✎ Write</strong> and write the maths with your pen (or mouse); it&rsquo;s turned into LaTeX as you write
        {OFFERS_ALTERNATIVES ? ', and when you pause you get up to three readings to choose from' : ''}. Recognition runs on this device (no internet needed once
        downloaded) using the TexTeller model{OFFERS_ALTERNATIVES ? ', in the app’s own fast engine' : ''}.{' '}
        {s.status === 'ready' ? 'Downloaded.' : s.status === 'error' ? `Last download failed: ${s.error}` : 'Needs a one-time download.'}
        {engine.threads > 0 && ` Engine: ${engine.threads === 1 ? '1 thread' : `${engine.threads} threads`}${engine.lastMs ? `, last reading took ${(engine.lastMs / 1000).toFixed(1)} s` : ''}.`}
        {single && !OFFERS_ALTERNATIVES && (
          <>
            {' '}
            Using one thread on this device (the faster multi-threaded start didn&rsquo;t work here).{' '}
            <button
              className="link-btn"
              onClick={() => {
                try {
                  localStorage.removeItem('marginalia:hwmath:threads')
                } catch {
                  /* ignore */
                }
                bump((n) => n + 1)
              }}
            >
              Try multi-threaded again
            </button>
          </>
        )}
      </p>
    </>
  )
}
