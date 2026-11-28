/**
 * Viewer mode: the read-only phone/tablet build (an installable web app).
 * On for builds made with VITE_VIEWER=1, or by adding ?viewer to the URL.
 */
export const VIEWER = import.meta.env.VITE_VIEWER === '1' || (typeof location !== 'undefined' && new URLSearchParams(location.search).has('viewer'))
