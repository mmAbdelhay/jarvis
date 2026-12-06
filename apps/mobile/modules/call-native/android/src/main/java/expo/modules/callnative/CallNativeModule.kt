package expo.modules.callnative

import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Rational
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Beta 2 calls on the phone: two small Android-only capabilities the call screen needs.
//
// 1. Picture-in-picture: while a call is live the activity is armed to shrink into the floating
//    window when the user leaves the app (API 31+ setAutoEnterEnabled; `enterPip` is the manual
//    path). The manifest side (supportsPictureInPicture, configChanges) is plugins/android-call-pip.cjs.
// 2. On-device speech recognition for the user's OWN captions. It uses
//    SpeechRecognizer.createOnDeviceSpeechRecognizer (API 31+), which by contract never sends audio
//    to a server; where no on-device recognizer or language pack exists it reports `unavailable` /
//    `no-language-pack` rather than falling back to the cloud recognizer.
//
// Not covered by a unit test (needs a device); the JS side (call-speech.ts, call-pip.ts) and every
// decision live in src/lib and are tested with fakes.
class CallNativeModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var running = false
  private var language: String? = null

  private val context: Context?
    get() = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("CallNative")

    Events("onSpeechPartial", "onSpeechFinal", "onSpeechError")

    Function("pipAvailable") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        context?.packageManager?.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) == true
    }

    Function("pipArm") { on: Boolean ->
      val activity = appContext.currentActivity
      if (activity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val builder = PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16))
        builder.setAutoEnterEnabled(on)
        activity.setPictureInPictureParams(builder.build())
      }
    }

    Function("isInPip") {
      val activity = appContext.currentActivity
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && activity?.isInPictureInPictureMode == true
    }

    Function("enterPip") {
      val activity = appContext.currentActivity
      if (activity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        activity.enterPictureInPictureMode(
          PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16)).build()
        )
      }
    }

    Function("speechAvailable") {
      val ctx = context
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        ctx != null &&
        SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)
    }

    Function("speechStart") { lang: String ->
      main.post { startListening(lang.ifEmpty { null }) }
    }

    Function("speechStop") {
      main.post { stopListening() }
    }

    OnDestroy {
      main.post { stopListening() }
    }
  }

  private fun fail(kind: String) {
    sendEvent("onSpeechError", mapOf("kind" to kind))
  }

  private fun startListening(lang: String?) {
    stopListening()
    val ctx = context
    if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      !SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)
    ) {
      fail("unavailable")
      return
    }
    language = lang
    running = true
    val r = SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
    recognizer = r
    r.setRecognitionListener(object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) {}
      override fun onBeginningOfSpeech() {}
      override fun onRmsChanged(rmsdB: Float) {}
      override fun onBufferReceived(buffer: ByteArray?) {}
      override fun onEndOfSpeech() {}
      override fun onEvent(eventType: Int, params: Bundle?) {}

      override fun onPartialResults(partialResults: Bundle?) {
        val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
        if (!text.isNullOrBlank()) sendEvent("onSpeechPartial", mapOf("text" to text))
      }

      override fun onResults(results: Bundle?) {
        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
        if (!text.isNullOrBlank()) sendEvent("onSpeechFinal", mapOf("text" to text))
        listenAgain()
      }

      override fun onError(error: Int) {
        when (error) {
          // Silence or nothing recognised: just keep listening.
          SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> listenAgain()
          SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> main.postDelayed({ listenAgain() }, 400)
          SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> stopWith("permission")
          SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
          SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> stopWith("no-language-pack")
          else -> stopWith("failed")
        }
      }
    })
    listen(r)
  }

  private fun listen(r: SpeechRecognizer) {
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      language?.let { putExtra(RecognizerIntent.EXTRA_LANGUAGE, it) }
    }
    r.startListening(intent)
  }

  private fun listenAgain() {
    val r = recognizer
    if (running && r != null) main.post { if (running) listen(r) }
  }

  private fun stopWith(kind: String) {
    stopListening()
    fail(kind)
  }

  private fun stopListening() {
    running = false
    recognizer?.let {
      try {
        it.cancel()
        it.destroy()
      } catch (_: Exception) {
      }
    }
    recognizer = null
  }
}
