import { updateSettings, useSettings } from '../lib/settings'
import { downloadModel, indexAllNotes, MODEL_SIZE, removeModel, useInkSearch } from './indexer'

/** Settings → Search handwriting */
export function InkSearchSetting() {
  const s = useInkSearch()
  const settings = useSettings()
  const on = !!settings.inkSearch
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`
  return (
    <>
      <div className="setting-row">
        <span>Search handwriting</span>
        <div className="seg">
          {!on ? (
            <button
              className="primary"
              onClick={() => {
                updateSettings({ inkSearch: true })
                if (s.model !== 'ready') void downloadModel()
              }}
            >
              Turn on{s.model === 'ready' ? '' : ` (${mb(MODEL_SIZE)})`}
            </button>
          ) : s.model === 'downloading' ? (
            <span className="setting-hint">
              Downloading… {mb(s.loaded)} of {mb(MODEL_SIZE)}
            </span>
          ) : s.model === 'ready' ? (
            <>
              <button disabled={!!s.working} onClick={() => void indexAllNotes()}>
                Read all notes
              </button>
              <button onClick={() => updateSettings({ inkSearch: false })}>Turn off</button>
            </>
          ) : (
            <button className="primary" onClick={() => void downloadModel()}>
              {s.model === 'error' ? 'Try again' : `Download (${mb(MODEL_SIZE)})`}
            </button>
          )}
        </div>
      </div>
      <p className="setting-hint">
        {s.working ||
          (s.model === 'error'
            ? `Download failed: ${s.error}`
            : 'Handwritten words in your notes are read on this device (no internet needed once downloaded) and added to search: a few seconds after you stop writing, only lines that changed. What’s read syncs with your notes, so your other devices can search it too.')}
        {s.model === 'ready' && !on && (
          <>
            {' '}
            <button className="link-btn" onClick={() => void removeModel()}>
              Remove the model ({mb(MODEL_SIZE)})
            </button>
          </>
        )}
      </p>
    </>
  )
}
