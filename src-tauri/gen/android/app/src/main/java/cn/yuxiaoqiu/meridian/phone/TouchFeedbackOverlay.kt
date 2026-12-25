package cn.yuxiaoqiu.meridian.phone

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator

/**
 * Lightweight, non-touchable visual touch indicator ("white pointer dot" +
 * ripple / swipe trail) drawn briefly over the exact screen coordinates
 * whenever Meridian dispatches a `phone_tap` or `phone_swipe`.
 *
 * Window layer selection:
 * 1. Prefers `TYPE_ACCESSIBILITY_OVERLAY` via [MeridianA11yService] when the
 *    accessibility service is connected (zero extra overlay permission needed).
 * 2. Falls back to `TYPE_APPLICATION_OVERLAY` when the user has granted
 *    "Display over other apps" (`Settings.canDrawOverlays`).
 * 3. Silently no-ops if neither overlay window type is available so touch
 *    dispatch never fails or blocks.
 */
object TouchFeedbackOverlay {
  private val mainHandler = Handler(Looper.getMainLooper())

  fun showTap(context: Context, x: Int, y: Int, longPressMs: Long = 0L) {
    val holdMs = if (longPressMs > 0L) longPressMs.coerceIn(300L, 1200L) else 0L
    val totalMs = (320L + holdMs).coerceAtMost(1500L)
    mainHandler.post {
      showOverlay(context) { viewContext ->
        TapDotView(viewContext, x.toFloat(), y.toFloat(), totalMs)
      }
    }
  }

  fun showSwipe(context: Context, x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long) {
    val gestureMs = durationMs.coerceIn(120L, 1500L)
    mainHandler.post {
      showOverlay(context) { viewContext ->
        SwipeTrailView(
          viewContext,
          x1.toFloat(),
          y1.toFloat(),
          x2.toFloat(),
          y2.toFloat(),
          gestureMs,
        )
      }
    }
  }

  private fun resolveWindowHost(context: Context): Pair<WindowManager, Int>? {
    val a11y = MeridianA11yService.instance
    if (a11y != null) {
      val wm = a11y.getSystemService(WindowManager::class.java)
      if (wm != null) {
        return wm to WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Settings.canDrawOverlays(context)) {
      val wm = context.applicationContext.getSystemService(WindowManager::class.java)
      if (wm != null) {
        return wm to WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      }
    }
    return null
  }

  private fun showOverlay(
    context: Context,
    createView: (Context) -> AnimatedTouchView,
  ) {
    val (wm, windowType) = resolveWindowHost(context) ?: return
    val appCtx = MeridianA11yService.instance ?: context.applicationContext
    val view = createView(appCtx)
    val params = WindowManager.LayoutParams(
      WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.MATCH_PARENT,
      windowType,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
        WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
        WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.TOP or Gravity.START
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        layoutInDisplayCutoutMode =
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }

    try {
      wm.addView(view, params)
      view.start {
        try {
          wm.removeViewImmediate(view)
        } catch (_: Throwable) {
        }
      }
    } catch (_: Throwable) {
      // Never let a cosmetic overlay error interfere with Phone Use execution.
    }
  }

  private abstract class AnimatedTouchView(context: Context) : View(context) {
    abstract fun start(onFinished: () -> Unit)
  }

  private class TapDotView(
    context: Context,
    private val cx: Float,
    private val cy: Float,
    private val durationMs: Long,
  ) : AnimatedTouchView(context) {
    private val density = resources.displayMetrics.density
    private var progress: Float = 0f

    private val coreFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      color = Color.WHITE
    }
    private val coreStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 1.5f * density
      color = Color.argb(150, 15, 23, 42)
    }
    private val rippleStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2.5f * density
      color = Color.rgb(43, 127, 255) // Yuerchu Blue500 accent ring
    }

    override fun start(onFinished: () -> Unit) {
      ValueAnimator.ofFloat(0f, 1f).apply {
        duration = durationMs
        interpolator = DecelerateInterpolator()
        addUpdateListener { anim ->
          progress = anim.animatedValue as Float
          invalidate()
        }
        addListener(object : AnimatorListenerAdapter() {
          override fun onAnimationEnd(animation: Animator) = onFinished()
          override fun onAnimationCancel(animation: Animator) = onFinished()
        })
        start()
      }
    }

    override fun onDraw(canvas: Canvas) {
      val fade = (1f - progress).coerceIn(0f, 1f)
      val coreRadius = (11f * density) * (1f - 0.15f * progress)
      val rippleRadius = (12f + 22f * progress) * density

      rippleStroke.alpha = (210 * fade).toInt()
      canvas.drawCircle(cx, cy, rippleRadius, rippleStroke)

      coreFill.alpha = (230 * fade).toInt()
      coreStroke.alpha = (140 * fade).toInt()
      canvas.drawCircle(cx, cy, coreRadius, coreFill)
      canvas.drawCircle(cx, cy, coreRadius, coreStroke)
    }
  }

  private class SwipeTrailView(
    context: Context,
    private val x1: Float,
    private val y1: Float,
    private val x2: Float,
    private val y2: Float,
    private val gestureMs: Long,
  ) : AnimatedTouchView(context) {
    private val density = resources.displayMetrics.density
    private var progress: Float = 0f

    private val trailPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeWidth = 6f * density
      color = Color.argb(180, 255, 255, 255)
    }
    private val trailOutline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeWidth = 8.5f * density
      color = Color.argb(110, 43, 127, 255)
    }
    private val dotFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      color = Color.WHITE
    }
    private val dotStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 1.5f * density
      color = Color.argb(150, 15, 23, 42)
    }

    override fun start(onFinished: () -> Unit) {
      ValueAnimator.ofFloat(0f, 1f).apply {
        duration = gestureMs + 180L
        interpolator = DecelerateInterpolator()
        addUpdateListener { anim ->
          progress = anim.animatedValue as Float
          invalidate()
        }
        addListener(object : AnimatorListenerAdapter() {
          override fun onAnimationEnd(animation: Animator) = onFinished()
          override fun onAnimationCancel(animation: Animator) = onFinished()
        })
        start()
      }
    }

    override fun onDraw(canvas: Canvas) {
      val moveT = (progress / 0.72f).coerceIn(0f, 1f)
      val fade = if (progress > 0.72f) ((1f - progress) / 0.28f).coerceIn(0f, 1f) else 1f
      val curX = x1 + (x2 - x1) * moveT
      val curY = y1 + (y2 - y1) * moveT

      trailOutline.alpha = (115 * fade).toInt()
      trailPaint.alpha = (190 * fade).toInt()
      canvas.drawLine(x1, y1, curX, curY, trailOutline)
      canvas.drawLine(x1, y1, curX, curY, trailPaint)

      val r = 10.5f * density
      dotFill.alpha = (235 * fade).toInt()
      dotStroke.alpha = (145 * fade).toInt()
      canvas.drawCircle(curX, curY, r, dotFill)
      canvas.drawCircle(curX, curY, r, dotStroke)
    }
  }
}
