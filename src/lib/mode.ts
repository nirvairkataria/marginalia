/**
 * Viewer mode: the read-only phone/tablet build (an installable web app).
 * On for builds made with VITE_VIEWER=1, or by adding ?viewer to the URL.
 */
export const VIEWER = import.meta.env.VITE_VIEWER === '1' || (typeof location !== 'undefined' && new URLSearchParams(location.search).has('viewer'))

/** The full editor as an installable web app (tablets, e.g. Android with an S Pen; served at …/app/). */
export const WEBAPP = import.meta.env.VITE_WEBAPP === '1'
