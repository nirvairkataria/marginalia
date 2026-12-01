package dev.marginalia.app

import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Marginalia's Android activity (copied over the generated one at build time,
 * see .github/workflows/ci.yml).
 *
 * S Pen button: Android's browser engine takes a stroke made with the S Pen's
 * button held and turns it into text selection, so a web page never sees it.
 * Here, before the web view gets the touch, a stroke that *starts* with the
 * button held is passed on as the pen's eraser end instead (the same as a pen
 * with an eraser on Windows). The app then erases with it (Settings → Eraser
 * button), and letting go of the button for the next stroke writes again.
 */
class MainActivity : TauriActivity() {
  /** The stroke in progress started with the button held: send all of it as the eraser. */
  private var eraserStroke = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Keep the app clear of the status bar, navigation bar and on-screen keyboard.
    val root = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
  }

  /**
   * Notes must lay out exactly as on the other devices (line breaks decide where ink
   * sits): don't scale the page's text with Android's font-size setting. (Zoom in
   * the app with a pinch instead.)
   */
  override fun onWebViewCreate(webView: WebView) {
    webView.settings.textZoom = 100
  }

  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    when (ev.actionMasked) {
      MotionEvent.ACTION_DOWN -> eraserStroke = isStylus(ev) && (ev.buttonState and STYLUS_BUTTONS) != 0
    }
    val forward = if (eraserStroke) asEraser(ev) else null
    val handled = super.dispatchTouchEvent(forward ?: ev)
    forward?.recycle()
    if (ev.actionMasked == MotionEvent.ACTION_UP || ev.actionMasked == MotionEvent.ACTION_CANCEL) eraserStroke = false
    return handled
  }

  private fun isStylus(ev: MotionEvent): Boolean = (0 until ev.pointerCount).any { ev.getToolType(it) == MotionEvent.TOOL_TYPE_STYLUS }

  /** The same event, with the stylus reported as an eraser and its buttons released. */
  private fun asEraser(ev: MotionEvent): MotionEvent {
    val n = ev.pointerCount
    val props = Array(n) { i ->
      MotionEvent.PointerProperties().also { p ->
        ev.getPointerProperties(i, p)
        if (p.toolType == MotionEvent.TOOL_TYPE_STYLUS) p.toolType = MotionEvent.TOOL_TYPE_ERASER
      }
    }
    val coords = Array(n) { i -> MotionEvent.PointerCoords().also { c -> ev.getPointerCoords(i, c) } }
    return MotionEvent.obtain(
      ev.downTime, ev.eventTime, ev.action, n, props, coords, ev.metaState,
      ev.buttonState and STYLUS_BUTTONS.inv(),
      ev.xPrecision, ev.yPrecision, ev.deviceId, ev.edgeFlags, ev.source, ev.flags,
    )
  }

  private companion object {
    const val STYLUS_BUTTONS = MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY or MotionEvent.BUTTON_SECONDARY
  }
}
