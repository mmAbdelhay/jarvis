package expo.modules.jarvisconnected

import android.animation.Animator
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.provider.Settings
import android.text.TextUtils
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The incoming-call screen over the lock screen: the caller title, one line, Accept and Decline.
 * Nothing else of the app is shown here. Accept first asks the keyguard to be dismissed, and only
 * then opens the app, so the app's content never appears over a locked phone.
 */
class IncomingCallActivity : Activity() {
  private var call: String = ""
  private var acting = false
  private val handler = Handler(Looper.getMainLooper())
  private val timeout = Runnable { finish() }
  private lateinit var root: LinearLayout
  private lateinit var headerView: TextView
  private lateinit var avatarView: TextView
  private lateinit var nameView: TextView
  private lateinit var subtitleView: TextView
  private lateinit var acceptButton: ImageButton
  private lateinit var declineButton: ImageButton
  private lateinit var acceptLabel: TextView
  private lateinit var declineLabel: TextView
  private val pulses = ArrayList<View>()
  private val animators = ArrayList<Animator>()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    // Edge to edge, light status/navigation icons on the dark background.
    window.setBackgroundDrawable(ColorDrawable(BG_TOP))
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= 28) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    if (Build.VERSION.SDK_INT >= 29) {
      window.isStatusBarContrastEnforced = false
      window.isNavigationBarContrastEnforced = false
    }
    @Suppress("DEPRECATION")
    window.decorView.systemUiVisibility =
      View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
    setContentView(buildViews())
    apply(intent)
    live = this
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    apply(intent)
  }

  override fun onDestroy() {
    stopAnimations()
    handler.removeCallbacks(timeout)
    if (live === this) live = null
    super.onDestroy()
  }

  /** Back dismisses the screen; the notification keeps ringing. Never accepts. */
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    finish()
  }

  private fun dp(v: Float): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

  private fun oval(color: Int, ring: Int? = null): GradientDrawable =
    GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(color)
      if (ring != null) setStroke(dp(1.5f), ring)
    }

  private fun roundButton(fill: Int, icon: Int, onClick: () -> Unit): ImageButton =
    ImageButton(this).apply {
      val base = oval(fill)
      val mask = oval(Color.WHITE)
      background = RippleDrawable(ColorStateList.valueOf(0x55FFFFFF), base, mask)
      setImageResource(icon)
      // A phone dialer has no focus ring; focus here tinted Decline pale before any touch.
      isFocusable = false
      scaleType = ImageView.ScaleType.CENTER_INSIDE
      setPadding(dp(22f), dp(22f), dp(22f), dp(22f))
      elevation = dp(4f).toFloat()
      setOnClickListener { onClick() }
    }

  private fun column(button: ImageButton, label: TextView): LinearLayout =
    LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      clipChildren = false
      addView(button, LinearLayout.LayoutParams(dp(76f), dp(76f)))
      addView(
        label,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
          .apply { topMargin = dp(12f) },
      )
    }

  private fun text(color: Int, size: Float, bold: Boolean = false): TextView =
    TextView(this).apply {
      setTextColor(color)
      textSize = size
      gravity = Gravity.CENTER
      typeface = if (bold) Typeface.create("sans-serif-medium", Typeface.BOLD) else Typeface.create("sans-serif", Typeface.NORMAL)
    }

  private fun buildViews(): ViewGroup {
    // Header: the app's small icon in accent, then "Jarvis".
    val header = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
    }
    try {
      val icon = ImageView(this)
      val drawable = getDrawable(ConnectedService.smallIcon(this))?.mutate()
      drawable?.setTint(ACCENT)
      icon.setImageDrawable(drawable)
      header.addView(icon, LinearLayout.LayoutParams(dp(16f), dp(16f)).apply { marginEnd = dp(6f) })
    } catch (e: Exception) {
      // No icon: the text alone.
    }
    headerView = text(TEXT_MUTED, 14f, bold = true)
    header.addView(headerView)

    // Avatar with two pulse rings behind it.
    val avatarSize = dp(128f)
    val frame = FrameLayout(this).apply { clipChildren = false; clipToPadding = false }
    val frameSize = dp(220f)
    val centered = { FrameLayout.LayoutParams(avatarSize, avatarSize, Gravity.CENTER) }
    for (i in 0..1) {
      val ring = View(this).apply {
        background = oval(0x00000000, ACCENT)
        alpha = 0f
      }
      pulses.add(ring)
      frame.addView(ring, centered())
    }
    avatarView = text(ACCENT_TEXT, 52f, bold = true).apply {
      background = oval(ACCENT_SOFT, (0x66 shl 24) or (ACCENT and 0xFFFFFF))
    }
    frame.addView(avatarView, centered())

    nameView = text(TEXT, 30f, bold = true).apply {
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    }
    subtitleView = text(TEXT_SECONDARY, 16f).apply {
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
    }

    declineButton = roundButton(DANGER, R.drawable.ic_call_decline) { decline() }
    acceptButton = roundButton(SUCCESS, R.drawable.ic_call_accept) { accept() }
    declineLabel = text(TEXT_SECONDARY, 14f)
    acceptLabel = text(TEXT_SECONDARY, 14f)
    // Start-to-end, so Arabic mirrors with Decline on the start side.
    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      clipChildren = false
      val cell = { LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f) }
      addView(column(declineButton, declineLabel), cell())
      addView(column(acceptButton, acceptLabel), cell())
    }

    val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
    val match = ViewGroup.LayoutParams.MATCH_PARENT
    root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      clipChildren = false
      background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(BG_TOP, BG_BOTTOM))
      addView(header, LinearLayout.LayoutParams(wrap, wrap).apply { topMargin = dp(48f) })
      addView(View(this@IncomingCallActivity), LinearLayout.LayoutParams(0, 0, 1f))
      addView(frame, LinearLayout.LayoutParams(frameSize, frameSize))
      addView(nameView, LinearLayout.LayoutParams(match, wrap).apply { topMargin = dp(24f); marginStart = dp(24f); marginEnd = dp(24f) })
      addView(subtitleView, LinearLayout.LayoutParams(match, wrap).apply { topMargin = dp(8f); marginStart = dp(24f); marginEnd = dp(24f) })
      addView(View(this@IncomingCallActivity), LinearLayout.LayoutParams(0, 0, 1.3f))
      addView(buttons, LinearLayout.LayoutParams(match, wrap).apply { bottomMargin = dp(72f) })
    }
    // Edge to edge: the bars are transparent over the gradient, the content stays clear of them.
    root.setOnApplyWindowInsetsListener { v, insets ->
      var left = insets.systemWindowInsetLeft
      var top = insets.systemWindowInsetTop
      var right = insets.systemWindowInsetRight
      var bottom = insets.systemWindowInsetBottom
      if (Build.VERSION.SDK_INT >= 28) {
        insets.displayCutout?.let {
          left = maxOf(left, it.safeInsetLeft)
          top = maxOf(top, it.safeInsetTop)
          right = maxOf(right, it.safeInsetRight)
          bottom = maxOf(bottom, it.safeInsetBottom)
        }
      }
      v.setPadding(left, top, right, bottom)
      insets
    }
    return root
  }

  private fun apply(intent: Intent) {
    val next = intent.getStringExtra(JarvisConnectedModule.EXTRA_CALL) ?: ""
    // A different call replaces a pending accept; the same call keeps its state.
    if (next != call) acting = false
    call = next
    val title = intent.getStringExtra(EXTRA_TITLE) ?: ""
    val body = intent.getStringExtra(EXTRA_BODY) ?: ""
    val caller = intent.getStringExtra(EXTRA_CALLER) ?: ""
    val shown = CallText.display(title, body, caller)
    nameView.text = shown.first
    subtitleView.text = shown.second
    headerView.text = "Jarvis"
    avatarView.text = CallText.initial(CallText.clean(caller).ifEmpty { shown.first })
    root.layoutDirection = when (intent.getIntExtra(EXTRA_DIR, 0)) {
      1 -> View.LAYOUT_DIRECTION_LTR
      2 -> View.LAYOUT_DIRECTION_RTL
      else -> View.LAYOUT_DIRECTION_LOCALE
    }
    acceptLabel.text = intent.getStringExtra(EXTRA_ACCEPT) ?: ""
    declineLabel.text = intent.getStringExtra(EXTRA_DECLINE) ?: ""
    acceptButton.contentDescription = acceptLabel.text
    declineButton.contentDescription = declineLabel.text
    setButtonsEnabled(!acting)
    handler.removeCallbacks(timeout)
    if (hasEnded(call)) {
      // The ring ended before this screen finished starting.
      finish()
      return
    }
    handler.postDelayed(timeout, JarvisConnectedModule.RING_TIMEOUT_MS)
  }

  private fun setButtonsEnabled(on: Boolean) {
    acceptButton.isEnabled = on
    declineButton.isEnabled = on
    val a = if (on) 1f else 0.5f
    acceptButton.alpha = a
    declineButton.alpha = a
    // The nudge only invites a tap that can be made.
    if (on) startNudge() else stopNudge()
  }

  private var resumed = false

  override fun onResume() {
    super.onResume()
    resumed = true
    startAnimations()
  }

  override fun onPause() {
    resumed = false
    stopAnimations()
    super.onPause()
  }

  private fun startAnimations() {
    stopAnimations()
    val scale = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    if (scale == 0f) return
    pulses.forEachIndexed { i, ring ->
      animators.add(
        ValueAnimator.ofFloat(0f, 1f).apply {
          duration = 1800
          startDelay = 900L * i
          repeatCount = ValueAnimator.INFINITE
          addUpdateListener {
            val f = it.animatedValue as Float
            ring.scaleX = 1f + 0.6f * f
            ring.scaleY = 1f + 0.6f * f
            ring.alpha = 0.25f * (1f - f)
          }
          start()
        },
      )
    }
    startNudge()
  }

  private var nudge: Animator? = null

  private fun startNudge() {
    if (nudge != null || !::acceptButton.isInitialized || !acceptButton.isEnabled || !resumed) return
    val scale = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    if (scale == 0f) return
    nudge = ObjectAnimator.ofFloat(acceptButton, View.TRANSLATION_Y, 0f, -dp(8f).toFloat()).apply {
      duration = 1200
      repeatCount = ValueAnimator.INFINITE
      repeatMode = ValueAnimator.REVERSE
      start()
    }
  }

  private fun stopNudge() {
    nudge?.cancel()
    nudge = null
    if (::acceptButton.isInitialized) acceptButton.translationY = 0f
  }

  private fun stopAnimations() {
    animators.forEach { it.cancel() }
    animators.clear()
    pulses.forEach { it.alpha = 0f }
    stopNudge()
  }

  private fun accept() {
    if (acting) return
    // Each button acts once: both go dead on the first tap. The call is the one tapped.
    acting = true
    setButtonsEnabled(false)
    val id = call
    val open = {
      // A different ring may have replaced this screen while the keyguard bouncer was up.
      if (id == call) {
        startActivity(
          JarvisConnectedModule.launchIntent(this)
            .setAction(JarvisConnectedModule.ACTION_ACCEPT)
            .putExtra(JarvisConnectedModule.EXTRA_CALL, id),
        )
        finish()
      }
    }
    val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (!keyguard.isKeyguardLocked) {
      open()
      return
    }
    keyguard.requestDismissKeyguard(
      this,
      object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() {
          open()
        }

        // Cancelled or error: stay on the call screen, ready to try again.
        override fun onDismissCancelled() = retry()

        override fun onDismissError() = retry()

        private fun retry() {
          if (id != call) return
          acting = false
          setButtonsEnabled(true)
        }
      },
    )
  }

  private fun decline() {
    if (acting) return
    acting = true
    setButtonsEnabled(false)
    sendBroadcast(
      Intent().setComponent(ComponentName(this, CallActionReceiver::class.java))
        .putExtra(JarvisConnectedModule.EXTRA_CALL, call)
        .putExtra(JarvisConnectedModule.EXTRA_ACTION, JarvisConnectedModule.ACTION_DECLINE),
    )
    finish()
  }

  companion object {
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"
    const val EXTRA_CALLER = "caller"
    /** 0 unknown (system locale), 1 left-to-right, 2 right-to-left. */
    const val EXTRA_DIR = "dir"
    const val EXTRA_ACCEPT = "acceptLabel"
    const val EXTRA_DECLINE = "declineLabel"

    private const val BG_TOP = 0xFF0B0D12.toInt()
    private const val BG_BOTTOM = 0xFF10131B.toInt()
    private const val TEXT = 0xFFF4F5F7.toInt()
    private const val TEXT_SECONDARY = 0xFFC9D0E0.toInt()
    private const val TEXT_MUTED = 0xFF9AA1B2.toInt()
    private const val ACCENT = 0xFF5CA3FF.toInt()
    private const val ACCENT_SOFT = 0xFF14203A.toInt()
    private const val ACCENT_TEXT = 0xFF8CBEFF.toInt()
    private const val SUCCESS = 0xFF3ECF8E.toInt()
    private const val DANGER = 0xFFFF6B6B.toInt()

    private val main = Handler(Looper.getMainLooper())

    /** `call` rings (again): an earlier end of the same id no longer closes its screen. */
    fun ringing(call: String) {
      main.post { ended.remove(call) }
    }

    // Main thread only.
    private var live: IncomingCallActivity? = null
    private val ended = HashMap<String, Long>()

    private fun hasEnded(call: String): Boolean {
      val now = SystemClock.elapsedRealtime()
      ended.values.removeAll { now - it > JarvisConnectedModule.RING_TIMEOUT_MS }
      return ended.containsKey(call)
    }

    /** The ring for `call` has ended: close its screen if it is the one shown, or the one about
     *  to be shown. Callable from any thread; the check and the finish both run on main. */
    fun finishFor(call: String) {
      main.post {
        ended[call] = SystemClock.elapsedRealtime()
        val screen = live
        if (screen != null && screen.call == call) screen.finish()
      }
    }
  }
}
