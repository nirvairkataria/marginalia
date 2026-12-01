import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { setPageZoom } from '../ink/zoom'

/**
 * Page zoom: the fixed-width page is first fitted to the window (scaled down
 * when the window is narrower), then the user can zoom in and out of it:
 *
 *  - pinch with two fingers (touch screens: tablets, Windows touch screens),
 *  - Ctrl + scroll wheel (a Windows touchpad pinch arrives as this too),
 *  - Ctrl + = / Ctrl + - / Ctrl + 0.
 *
 * Only the page zooms (around the fingers / mouse pointer); the toolbar,
 * sidebar and menus stay where they are. The browser's own pinch zoom is
 * switched off (it zoomed everything, toolbar included, off the screen).
 */

const MIN_USER = 0.5
/** Largest total zoom (page px -> CSS px) */
const MAX_ZOOM = 3
const MIN_ZOOM = 0.3

export function usePageZoom(pageWidth: number) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(1)
  const [user, setUser] = useState(1)
  const fitRef = useRef(1)
  const userRef = useRef(1)
  const total = (f: number, u: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, f * u))
  const zoom = total(fit, user)

  useLayoutEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const update = () => {
      const available = el.clientWidth - 32
      const f = Math.min(1, Math.max(0.35, available / pageWidth))
      fitRef.current = f
      setFit(f)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [pageWidth])

  useEffect(() => setPageZoom(zoom), [zoom])

  /**
   * Set the user zoom, keeping the page point (u, v) (page px) under the screen
   * point (cx, cy). Applied straight to the page (smooth while pinching); React
   * catches up once per frame.
   */
  const commitFrame = useRef(0)
  const apply = useCallback((nextUser: number, u: number, v: number, cx: number, cy: number) => {
    const scroller = scrollerRef.current
    const page = scroller?.querySelector<HTMLElement>(':scope > .page')
    if (!scroller || !page) return
    const f = fitRef.current
    const nu = Math.min(MAX_ZOOM / f, Math.max(MIN_USER, nextUser))
    const z = total(f, nu)
    userRef.current = nu
    page.style.zoom = String(z)
    setPageZoom(z)
    const r = page.getBoundingClientRect()
    scroller.scrollLeft += r.left + u * z - cx
    scroller.scrollTop += r.top + v * z - cy
    cancelAnimationFrame(commitFrame.current)
    commitFrame.current = requestAnimationFrame(() => setUser(userRef.current))
  }, [])

  /*
   * While pinching (or turning the wheel), the page is only scaled visually (a GPU
   * transform: smooth on tablets); the real zoom (which lays the whole note out again
   * and redraws the ink) is applied once, when the gesture ends.
   */
  const preview = useRef<{ z0: number; left: number; top: number; nu: number; u: number; v: number; cx: number; cy: number } | null>(null)
  const pageEl = () => scrollerRef.current?.querySelector<HTMLElement>(':scope > .page') ?? null

  const show = useCallback((nextUser: number, u: number, v: number, cx: number, cy: number) => {
    const page = pageEl()
    if (!page) return
    const f = fitRef.current
    const nu = Math.min(MAX_ZOOM / f, Math.max(MIN_USER, nextUser))
    const z = total(f, nu)
    let p = preview.current
    if (!p) {
      const r = page.getBoundingClientRect()
      p = preview.current = { z0: total(f, userRef.current), left: r.left, top: r.top, nu, u, v, cx, cy }
      page.style.transformOrigin = '0 0'
      page.style.willChange = 'transform'
    }
    Object.assign(p, { nu, u, v, cx, cy })
    // Page point (u, v) at the screen point (cx, cy). Lengths inside the page are zoomed by z0.
    const tx = cx - (p.left + u * z)
    const ty = cy - (p.top + v * z)
    page.style.transform = `translate(${tx / p.z0}px, ${ty / p.z0}px) scale(${z / p.z0})`
  }, [])

  const settle = useCallback(() => {
    const p = preview.current
    const page = pageEl()
    if (!p || !page) return
    preview.current = null
    page.style.transform = ''
    page.style.transformOrigin = ''
    page.style.willChange = ''
    apply(p.nu, p.u, p.v, p.cx, p.cy)
  }, [apply])

  /** Page point under a screen point (also while a zoom is being previewed). */
  const pagePoint = useCallback((cx: number, cy: number) => {
    const p = preview.current
    if (p) {
      const z = total(fitRef.current, p.nu)
      return { u: p.u + (cx - p.cx) / z, v: p.v + (cy - p.cy) / z }
    }
    const page = pageEl()
    if (!page) return null
    const r = page.getBoundingClientRect()
    const z = total(fitRef.current, userRef.current)
    return { u: (cx - r.left) / z, v: (cy - r.top) / z }
  }, [])

  const zoomBy = useCallback(
    (factor: number, cx?: number, cy?: number) => {
      const scroller = scrollerRef.current
      if (!scroller) return
      const sr = scroller.getBoundingClientRect()
      const x = cx ?? sr.left + sr.width / 2
      const y = cy ?? sr.top + sr.height / 3
      const p = pagePoint(x, y)
      if (p) apply(userRef.current * factor, p.u, p.v, x, y)
    },
    [apply, pagePoint],
  )

  const reset = useCallback(() => zoomBy(1 / userRef.current), [zoomBy])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return

    // Ctrl + wheel (and touchpad pinch, which browsers send as Ctrl + wheel).
    let wheelTimer = 0
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
      const p = pagePoint(e.clientX, e.clientY)
      if (!p) return
      const current = preview.current?.nu ?? userRef.current
      show(current * Math.exp(-dy * 0.0015), p.u, p.v, e.clientX, e.clientY)
      window.clearTimeout(wheelTimer)
      wheelTimer = window.setTimeout(settle, 160)
    }

    // Two-finger pinch: zoom and pan together, the page following the fingers.
    let pinch: { d0: number; user0: number; u: number; v: number } | null = null
    const two = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]]
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }
    }
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        pinch = null
        return
      }
      const t = two(e)
      const p = pagePoint(t.x, t.y)
      if (p && t.d > 0) pinch = { d0: t.d, user0: userRef.current, ...p }
    }
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return
      if (e.cancelable) e.preventDefault()
      const t = two(e)
      show(pinch.user0 * (t.d / pinch.d0), pinch.u, pinch.v, t.x, t.y)
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinch) {
        pinch = null
        settle()
      }
    }

    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      if (e.key === '=' || e.key === '+') zoomBy(1.2)
      else if (e.key === '-' || e.key === '_') zoomBy(1 / 1.2)
      else if (e.key === '0') reset()
      else return
      e.preventDefault()
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', onTouchEnd, { passive: true })
    window.addEventListener('keydown', onKey)
    // Elsewhere (toolbar, sidebar), Ctrl + wheel mustn't zoom the whole app either.
    const blockAppZoom = (e: WheelEvent) => {
      if ((e.ctrlKey || e.metaKey) && !el.contains(e.target as Node)) e.preventDefault()
    }
    window.addEventListener('wheel', blockAppZoom, { passive: false })
    // iPad Safari: its own pinch zoom starts from "gesture" events.
    const blockGesture = (e: Event) => e.preventDefault()
    document.addEventListener('gesturestart', blockGesture)
    return () => {
      document.removeEventListener('gesturestart', blockGesture)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('wheel', blockAppZoom)
    }
  }, [show, settle, pagePoint, zoomBy, reset])

  return { scrollerRef, zoom, userZoom: user, resetZoom: reset, zoomBy }
}
