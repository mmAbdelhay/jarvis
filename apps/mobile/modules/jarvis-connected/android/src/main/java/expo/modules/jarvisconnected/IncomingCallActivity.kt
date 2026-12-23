package expo.modules.jarvisconnected

import android.app.Activity
import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The incoming-call screen over the lock screen: the caller title, one line, Accept and Decline.
 * Nothing else of the app is shown here. Accept first asks the keyguard to be dismissed, and only
 * then opens the app, so the app's content never appears over a locked phone.
 */
class IncomingCallActivity : Activity() {
  private var call: String = ""
  private val handler = Handler(Looper.getMainLooper())
  private val timeout = Runnable { finish() }
  private lateinit var titleView: TextView
  private lateinit var bodyView: TextView
  private lateinit var acceptButton: Button
  private lateinit var declineButton: Button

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
    handler.removeCallbacks(timeout)
    if (live === this) live = null
    super.onDestroy()
  }

  /** Back dismisses the screen; the notification keeps ringing. Never accepts. */
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    finish()
  }

  private fun buildViews(): ViewGroup {
    val pad = (24 * resources.displayMetrics.density).toInt()
    titleView = TextView(this).apply {
      setTextColor(Color.WHITE)
      textSize = 32f
      setTypeface(typeface, Typeface.BOLD)
      gravity = Gravity.CENTER
    }
    bodyView = TextView(this).apply {
      setTextColor(Color.LTGRAY)
      textSize = 18f
      gravity = Gravity.CENTER
    }
    acceptButton = Button(this).apply { setOnClickListener { accept() } }
    declineButton = Button(this).apply { setOnClickListener { decline() } }
    val buttons = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      val params = { LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { setMargins(pad / 2, 0, pad / 2, 0) } }
      addView(declineButton, params())
      addView(acceptButton, params())
    }
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.BLACK)
      setPadding(pad, pad, pad, pad)
      addView(titleView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
      addView(bodyView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, pad / 2, 0, pad * 2) })
      addView(buttons, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
  }

  private fun apply(intent: Intent) {
    call = intent.getStringExtra(JarvisConnectedModule.EXTRA_CALL) ?: ""
    titleView.text = intent.getStringExtra(EXTRA_TITLE) ?: ""
    bodyView.text = intent.getStringExtra(EXTRA_BODY) ?: ""
    acceptButton.text = intent.getStringExtra(EXTRA_ACCEPT) ?: ""
    declineButton.text = intent.getStringExtra(EXTRA_DECLINE) ?: ""
    // Re-enabled for a new ring that replaces a used screen.
    acceptButton.isEnabled = true
    declineButton.isEnabled = true
    handler.removeCallbacks(timeout)
    if (hasEnded(call)) {
      // The ring ended before this screen finished starting.
      finish()
      return
    }
    handler.postDelayed(timeout, JarvisConnectedModule.RING_TIMEOUT_MS)
  }

  private fun accept() {
    // Each button acts once: both go dead on the first tap.
    acceptButton.isEnabled = false
    declineButton.isEnabled = false
    val open = {
      startActivity(
        JarvisConnectedModule.launchIntent(this)
          .setAction(JarvisConnectedModule.ACTION_ACCEPT)
          .putExtra(JarvisConnectedModule.EXTRA_CALL, call),
      )
      finish()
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
          acceptButton.isEnabled = true
          declineButton.isEnabled = true
        }
      },
    )
  }

  private fun decline() {
    acceptButton.isEnabled = false
    declineButton.isEnabled = false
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
    const val EXTRA_ACCEPT = "acceptLabel"
    const val EXTRA_DECLINE = "declineLabel"

    private val main = Handler(Looper.getMainLooper())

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
