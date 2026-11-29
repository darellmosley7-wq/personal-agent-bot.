package bot.personal.agent

import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class LookListenService : Service() {
    private val uploader by lazy { ObservationUploader(this) }
    private val io = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(mainLooper)
    private val ended = AtomicBoolean(false)

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null
    private var recognizer: SpeechRecognizer? = null
    private var sessionKey: String = ""
    private var startedAt: Long = 0
    private var useMic: Boolean = false
    private var paused: Boolean = false
    private var foreground: Boolean = false
    private var announced: Boolean = false
    private var unauthorized: Boolean = false
    private var listening: Boolean = false
    private var restartPosted: Boolean = false
    private var lastSignature: Long? = null
    private var startedTypes: Int = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PAUSE -> if (!ended.get() && projection != null) setPaused(!paused)
            ACTION_STOP -> endSession()
            ACTION_START -> startCapture(intent)
            else -> if (projection == null && !foreground) stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        ended.set(true)
        releaseCapture()
        io.shutdown()
        super.onDestroy()
    }

    private fun startCapture(intent: Intent) {
        if (projection != null || announced) return
        useMic = intent.getBooleanExtra(EXTRA_USE_MIC, false) &&
            ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
        val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        val resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        becomeForeground()
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            endSession()
            return
        }
        try {
            val created = getSystemService(MediaProjectionManager::class.java)
                .getMediaProjection(resultCode, resultData)
            if (created == null) {
                endSession()
                return
            }
            projection = created
            val (width, height, dpi) = captureSize()
            val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            imageReader = reader
            val thread = HandlerThread("look-listen-capture")
            thread.start()
            captureThread = thread
            val handler = Handler(thread.looper)
            captureHandler = handler
            created.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    mainHandler.post { endSession() }
                }
            }, handler)
            virtualDisplay = created.createVirtualDisplay(
                "PersonalAgentLookListen",
                width,
                height,
                dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                handler,
            )
            sessionKey = UUID.randomUUID().toString()
            startedAt = SystemClock.elapsedRealtime()
            announced = true
            paused = false
            LookListenHub.publish("running", sessionKey)
            if (useMic) startSpeech()
            scheduleCapture(1_000L)
        } catch (_: RuntimeException) {
            endSession()
        }
    }

    private fun becomeForeground() {
        startedTypes = foregroundTypes()
        startForeground(ONGOING_ID, buildNotification(), startedTypes)
        foreground = true
    }

    private fun foregroundTypes(): Int {
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        if (useMic) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        return types
    }

    private fun captureSize(): Triple<Int, Int, Int> {
        val bounds = getSystemService(WindowManager::class.java).currentWindowMetrics.bounds
        val widthPx = bounds.width().coerceAtLeast(1)
        val heightPx = bounds.height().coerceAtLeast(1)
        val dpi = resources.configuration.densityDpi.coerceAtLeast(120)
        val targetW = 360
        val height = (heightPx.toLong() * targetW / widthPx).toInt().coerceAtLeast(1)
        val density = (dpi.toLong() * targetW / widthPx).toInt().coerceAtLeast(120)
        return Triple(targetW, height, density)
    }

    private fun scheduleCapture(delayMs: Long) {
        val handler = captureHandler ?: return
        handler.postDelayed({
            if (ended.get()) return@postDelayed
            if (!paused) captureFrame()
            scheduleCapture(4_000L)
        }, delayMs)
    }

    private fun captureFrame() {
        val reader = imageReader ?: return
        val image = try {
            reader.acquireLatestImage()
        } catch (_: RuntimeException) {
            null
        } ?: return
        try {
            val bitmap = imageToBitmap(image)
            val (signature, luma) = sample(bitmap)
            if (luma < 8 || signature == lastSignature) {
                bitmap.recycle()
                return
            }
            lastSignature = signature
            val dataUrl = FrameEncoder.toDataUrl(bitmap)
            bitmap.recycle()
            if (dataUrl == null || ended.get()) return
            val at = elapsedSeconds()
            val key = sessionKey
            io.execute {
                val frames = JSONArray().put(JSONObject().put("at", at).put("image", dataUrl))
                val code = uploader.post(key, "open", frames, JSONArray())
                if (code == 401) mainHandler.post { markUnauthorized() }
            }
        } finally {
            image.close()
        }
    }

    private fun imageToBitmap(image: Image): Bitmap {
        val plane = image.planes[0]
        val buffer = plane.buffer
        buffer.rewind()
        val pixelStride = plane.pixelStride.coerceAtLeast(1)
        val rowPadding = plane.rowStride - pixelStride * image.width
        val full = Bitmap.createBitmap(
            image.width + rowPadding / pixelStride,
            image.height,
            Bitmap.Config.ARGB_8888,
        )
        full.copyPixelsFromBuffer(buffer)
        if (rowPadding == 0) return full
        val cropped = Bitmap.createBitmap(full, 0, 0, image.width, image.height)
        full.recycle()
        return cropped
    }

    private fun sample(bitmap: Bitmap): Pair<Long, Int> {
        var signature = 1125899906842597L
        var luma = 0L
        var count = 0
        val stepX = (bitmap.width / 10).coerceAtLeast(1)
        val stepY = (bitmap.height / 10).coerceAtLeast(1)
        var y = stepY / 2
        while (y < bitmap.height) {
            var x = stepX / 2
            while (x < bitmap.width) {
                val pixel = bitmap.getPixel(x, y)
                val red = (pixel shr 16) and 0xff
                val green = (pixel shr 8) and 0xff
                val blue = pixel and 0xff
                luma += (red * 3 + green * 6 + blue) / 10
                signature = signature * 131 + pixel
                count += 1
                x += stepX
            }
            y += stepY
        }
        val average = if (count == 0) 0 else (luma / count).toInt()
        return signature to average
    }

    private fun elapsedSeconds(): Double {
        val raw = (SystemClock.elapsedRealtime() - startedAt) / 1000.0
        return raw.coerceIn(0.0, 60.0 * 60.0 * 4.0)
    }

    private fun startSpeech() {
        if (!useMic || paused || ended.get()) return
        mainHandler.post {
            if (!useMic || paused || ended.get() || listening) return@post
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                useMic = false
                updateNotification()
                return@post
            }
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this).also {
                    it.setRecognitionListener(speechListener)
                }
            }
            val recognize = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            try {
                recognizer?.startListening(recognize)
                listening = true
            } catch (_: SecurityException) {
                useMic = false
                updateNotification()
            }
        }
    }

    private fun restartSpeechSoon() {
        if (restartPosted || !useMic || paused || ended.get()) return
        restartPosted = true
        mainHandler.postDelayed({
            restartPosted = false
            listening = false
            startSpeech()
        }, 400)
    }

    private val speechListener = object : RecognitionListener {
        override fun onReadyForSpeech(params: android.os.Bundle?) = Unit
        override fun onBeginningOfSpeech() = Unit
        override fun onRmsChanged(rmsdB: Float) = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() {
            listening = false
        }
        override fun onError(error: Int) {
            listening = false
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                useMic = false
                updateNotification()
                return
            }
            restartSpeechSoon()
        }
        override fun onResults(results: android.os.Bundle?) {
            listening = false
            val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
            if (!text.isNullOrBlank()) publishCue(text)
            restartSpeechSoon()
        }
        override fun onPartialResults(partialResults: android.os.Bundle?) = Unit
        override fun onEvent(eventType: Int, params: android.os.Bundle?) = Unit
    }

    private fun publishCue(text: String) {
        val clean = text.trim().take(500)
        if (clean.isEmpty() || ended.get()) return
        val at = elapsedSeconds()
        val key = sessionKey
        io.execute {
            val cues = JSONArray().put(JSONObject().put("at", at).put("text", clean))
            val code = uploader.post(key, "open", JSONArray(), cues)
            if (code == 401) mainHandler.post { markUnauthorized() }
        }
    }

    private fun stopSpeech() {
        restartPosted = false
        listening = false
        try {
            recognizer?.cancel()
        } catch (_: RuntimeException) {
        }
        try {
            recognizer?.destroy()
        } catch (_: RuntimeException) {
        }
        recognizer = null
    }

    private fun setPaused(value: Boolean) {
        if (ended.get()) return
        paused = value
        if (value) {
            try {
                recognizer?.stopListening()
            } catch (_: RuntimeException) {
            }
            listening = false
        } else if (useMic) {
            startSpeech()
        }
        updateNotification()
        LookListenHub.publish(if (value) "paused" else "running")
    }

    private fun updateNotification() {
        if (!foreground || ended.get()) return
        startForeground(ONGOING_ID, buildNotification(), startedTypes)
    }

    private fun markUnauthorized() {
        if (unauthorized) return
        unauthorized = true
        endSession()
    }

    private fun endSession() {
        if (!ended.compareAndSet(false, true)) return
        paused = true
        mainHandler.post { stopSpeech() }
        val key = sessionKey
        val shouldUpload = announced && key.isNotEmpty() && !unauthorized
        io.execute {
            if (shouldUpload) uploader.post(key, "ready", JSONArray(), JSONArray())
            mainHandler.post { teardown() }
        }
    }

    private fun teardown() {
        releaseCapture()
        if (foreground) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            foreground = false
        }
        when {
            unauthorized -> showSignInNotification()
            announced -> showReviewNotification()
        }
        val next = if (announced && !unauthorized) "ready" else "idle"
        LookListenHub.publish(next, if (announced) sessionKey else "")
        stopSelf()
    }

    private fun releaseCapture() {
        captureHandler?.removeCallbacksAndMessages(null)
        try {
            virtualDisplay?.release()
        } catch (_: RuntimeException) {
        }
        virtualDisplay = null
        try {
            imageReader?.close()
        } catch (_: RuntimeException) {
        }
        imageReader = null
        try {
            projection?.stop()
        } catch (_: RuntimeException) {
        }
        projection = null
        captureThread?.quitSafely()
        captureThread = null
        captureHandler = null
    }

    private fun buildNotification(): Notification {
        val text = when {
            paused -> getString(R.string.notif_paused)
            useMic -> getString(R.string.notif_running)
            else -> getString(R.string.notif_running_silent)
        }
        val pauseAction = NotificationCompat.Action.Builder(
            0,
            getString(if (paused) R.string.action_resume else R.string.action_pause),
            servicePending(ACTION_PAUSE),
        ).build()
        val stopAction = NotificationCompat.Action.Builder(
            0,
            getString(R.string.action_stop),
            servicePending(ACTION_STOP),
        ).build()
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openAppPending())
            .addAction(pauseAction)
            .addAction(stopAction)
            .build()
    }

    private fun showReviewNotification() {
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle(getString(R.string.review_title))
            .setContentText(getString(R.string.review_text))
            .setStyle(NotificationCompat.BigTextStyle().bigText(getString(R.string.review_text)))
            .setAutoCancel(true)
            .setContentIntent(openAppPending())
            .build()
        getSystemService(NotificationManager::class.java).notify(REVIEW_ID, notification)
    }

    private fun showSignInNotification() {
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle(getString(R.string.signin_title))
            .setContentText(getString(R.string.signin_text))
            .setStyle(NotificationCompat.BigTextStyle().bigText(getString(R.string.signin_text)))
            .setAutoCancel(true)
            .setContentIntent(openAppPending())
            .build()
        getSystemService(NotificationManager::class.java).notify(REVIEW_ID, notification)
    }

    private fun servicePending(action: String): PendingIntent {
        val intent = Intent(this, LookListenService::class.java).apply { this.action = action }
        return PendingIntent.getService(
            this,
            action.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun openAppPending(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            this,
            7,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    companion object {
        const val CHANNEL_ID = "look_listen"
        private const val ONGOING_ID = 4101
        private const val REVIEW_ID = 4102
        private const val ACTION_START = "bot.personal.agent.START"
        private const val ACTION_PAUSE = "bot.personal.agent.PAUSE"
        private const val ACTION_STOP = "bot.personal.agent.STOP"
        private const val EXTRA_RESULT_CODE = "resultCode"
        private const val EXTRA_RESULT_DATA = "resultData"
        private const val EXTRA_USE_MIC = "useMic"

        fun start(context: Context, resultCode: Int, data: Intent, useMic: Boolean) {
            val intent = Intent(context, LookListenService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_RESULT_CODE, resultCode)
                putExtra(EXTRA_RESULT_DATA, data)
                putExtra(EXTRA_USE_MIC, useMic)
            }
            context.startForegroundService(intent)
        }

        fun stop(context: Context) {
            context.startService(Intent(context, LookListenService::class.java).apply { action = ACTION_STOP })
        }

        fun pause(context: Context) {
            context.startService(Intent(context, LookListenService::class.java).apply { action = ACTION_PAUSE })
        }
    }
}
