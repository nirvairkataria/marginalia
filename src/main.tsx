import 'katex/dist/katex.min.css'
// The page's fonts ship with the app, so a note lays out identically on every
// device (Windows, Android, iPad, browsers): line breaks, and with them where
// ink sits, depend on the exact widths of the letters.
import '@fontsource/gelasio/400.css'
import '@fontsource/gelasio/400-italic.css'
import '@fontsource/gelasio/700.css'
import '@fontsource/gelasio/700-italic.css'
import '@fontsource-variable/open-sans/index.css'
import '@fontsource/cascadia-code/400.css'
import '@fontsource/cascadia-code/700.css'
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

// Lay the note out once the page fonts are ready (they're local files: this is quick),
// so text and ink are never placed with a stand-in font first.
const pageFonts = ['400 17px Gelasio', 'italic 400 17px Gelasio', '700 17px Gelasio', '700 24px "Open Sans Variable"', '400 15px "Cascadia Code"']
void Promise.race([Promise.all(pageFonts.map((f) => document.fonts.load(f).catch(() => []))), new Promise((r) => setTimeout(r, 2500))]).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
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
