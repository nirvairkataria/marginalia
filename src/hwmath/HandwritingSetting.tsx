import { useEffect, useState } from 'react'
import { downloadModel, engine, offersAlternatives, onEngineChange, removeModel, setGpuAllowed, useModelState } from './recognizer'

/** Settings → Equations: the on-device handwriting model (download / remove) and its engine. */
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
  const read = (key: string) => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  const single = read('marginalia:hwmath:threads') === '1'
  const gpuOff = read('marginalia:hwmath:gpu') === 'off'
  const device =
    engine.device === 'native'
      ? 'the app’s own engine'
      : engine.device === 'gpu'
        ? 'the graphics chip'
        : engine.device === 'cpu'
          ? `the CPU (${engine.threads === 1 ? '1 thread' : `${engine.threads} threads`})`
          : ''
  return (
    <>
      <div className="setting-row">
        <span>Handwriting to maths</span>
        <div className="seg">
          {s.status === 'ready' ? (
            <>
              {s.upgrade ? (
                <button className="primary" onClick={() => void downloadModel().catch(() => {})}>
                  Faster version ({mb(s.upgrade)})
                </button>
              ) : null}
              <button onClick={() => window.confirm('Remove the handwriting model from this device? You can download it again any time.') && void removeModel()}>Remove</button>
            </>
          ) : s.status === 'downloading' ? (
            <span className="setting-hint">
              Downloading… {mb(s.loaded)} of {mb(s.total)}
            </span>
          ) : (
            <button className="primary" onClick={() => void downloadModel().catch(() => {})}>
              Download{s.status === 'missing' ? ` (${mb(s.bytes)})` : ''}
            </button>
          )}
        </div>
      </div>
      <p className="setting-hint">
        In an equation, press <strong>✎ Write</strong> and write the maths with your pen (or mouse); it&rsquo;s turned into LaTeX as you write
        {offersAlternatives() ? ', and when you pause you get up to three readings to choose from' : ''}. Recognition runs on this device (no internet needed once
        downloaded) using the TexTeller model.{' '}
        {s.status === 'ready' ? 'Downloaded.' : s.status === 'error' ? `Last download failed: ${s.error}` : 'Needs a one-time download.'}
        {s.status === 'ready' && s.upgrade ? ' This device’s graphics chip can run a faster version (with alternative readings).' : ''}
        {device && ` Running on ${device}${engine.lastMs ? `; last reading took ${(engine.lastMs / 1000).toFixed(1)} s` : ''}.`}
        {gpuOff && (
          <>
            {' '}
            The graphics chip is off for handwriting on this device{engine.gpuError ? ` (it failed: ${engine.gpuError})` : ''}.{' '}
            <button className="link-btn" onClick={() => (setGpuAllowed(true), bump((n) => n + 1))}>
              Try the graphics chip again
            </button>
          </>
        )}
        {single && engine.device !== 'gpu' && engine.device !== 'native' && (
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
