import 'katex/dist/katex.min.css'
import { MathfieldElement } from 'mathlive'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { VIEWER, WEBAPP } from './lib/mode'
import { requestPersistentStorage } from './lib/storage'

// MathLive renders with the KaTeX fonts already loaded by katex.min.css.
MathfieldElement.fontsDirectory = null
MathfieldElement.soundsDirectory = null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Ask the browser not to clear stored notes when the device is low on space.
void requestPersistentStorage()

// Viewer and tablet editor (web apps): installable and usable offline.
if (VIEWER || WEBAPP) {
  const link = document.createElement('link')
  link.rel = 'manifest'
  link.href = `${import.meta.env.BASE_URL}${WEBAPP ? 'manifest-app.webmanifest' : 'manifest.webmanifest'}`
  document.head.appendChild(link)
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
    // Hand the worker everything this first visit loaded, so the app opens offline.
    void navigator.serviceWorker.ready.then((reg) => {
      const urls = [location.href.split('?')[0], ...performance.getEntriesByType('resource').map((r) => r.name)]
      reg.active?.postMessage({ type: 'cache', urls })
    })
  }
}
