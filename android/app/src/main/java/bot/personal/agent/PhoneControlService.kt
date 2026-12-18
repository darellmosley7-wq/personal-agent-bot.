package bot.personal.agent

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class PhoneControlService : Service() {
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(mainLooper)
    private val halted = AtomicBoolean(false)
    private val confirms = ConcurrentHashMap<Int, JSONObject>()
    private var posted = false
    private var lastReminder = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> halt()
            ACTION_RESUME -> resume()
            ACTION_CONFIRM -> confirm(intent.getIntExtra(EXTRA_ID, -1))
            ACTION_DENY -> deny(intent.getIntExtra(EXTRA_ID, -1))
            else -> begin()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        io.shutdownNow()
        super.onDestroy()
    }

    private fun begin() {
        running = true
        startForeground(ONGOING_ID, notification(halted.get()), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        if (posted) return
        posted = true
        io.execute {
            val status = AgentApi.get(this, "/api/phone/status")
            if (status?.optBoolean("stopped") == true) {
                halted.set(true)
                haltedPublic = true
            }
            main.post { if (posted) refresh() }
            while (!io.isShutdown) {
                tick()
                SystemClock.sleep(3_000)
            }
        }
    }

    private fun tick() {
        if (SystemClock.elapsedRealtime() - lastReminder > 20_000) {
            lastReminder = SystemClock.elapsedRealtime()
            ReminderPoller.poll(this)
        }
        val payload = AgentApi.get(this, "/api/phone/poll") ?: return
        if (payload.optBoolean("stopped")) {
            halted.set(true)
            haltedPublic = true
            main.post { refresh() }
            return
        }
        val actions = payload.optJSONArray("actions") ?: return
        var acted = false
        for (index in 0 until actions.length()) {
            val action = actions.optJSONObject(index) ?: continue
            val id = action.optInt("id")
            if (action.optString("status") == "needs_confirm" || action.optBoolean("sensitive") || SENSITIVE.containsMatchIn(action.toString())) {
                if (!confirms.containsKey(id)) {
                    confirms[id] = action
                    main.post { ask(action) }
                }
                continue
            }
            if (halted.get() || acted) continue
            acted = true
            runAction(action, confirmed = false)
        }
    }

    private fun runAction(action: JSONObject, confirmed: Boolean) {
        if (halted.get()) {
            report(action.optInt("id"), false, null, "Phone control is stopped.", cancelled = true)
            return
        }
        val kind = action.optString("kind")
        val payload = action.optJSONObject("payload") ?: JSONObject()
        main.post {
            if (halted.get()) {
                report(action.optInt("id"), false, null, "Phone control is stopped.", cancelled = true)
                return@post
            }
            val service = AgentAccessibilityService.instance
            if (service == null) {
                report(action.optInt("id"), false, null, "Turn on Accessibility for Personal Agent.")
                return@post
            }
            val error = perform(service, kind, payload, confirmed)
            if (error == "password" && !confirmed) {
                val copy = JSONObject(action.toString())
                confirms[action.optInt("id")] = copy
                ask(copy)
                return@post
            }
            main.postDelayed({
                val screen = runCatching { AgentAccessibilityService.instance?.screen() }.getOrNull()
                report(action.optInt("id"), error == null, screen, error ?: "")
            }, 500)
        }
    }

    private fun perform(service: AgentAccessibilityService, kind: String, payload: JSONObject, confirmed: Boolean): String? {
        val pack = service.activePackage()
        if (!confirmed && (kind == "tap" || kind == "type" || kind == "scroll") && SENSITIVE.containsMatchIn(pack)) return "password"
        return when (kind) {
            "launch" -> service.launchApp(payload.optString("app"))
            "tap" -> service.tap(
                payload.optString("text").ifBlank { null },
                payload.optDouble("x").takeIf { payload.has("x") }?.toFloat(),
                payload.optDouble("y").takeIf { payload.has("y") }?.toFloat(),
            )
            "type" -> {
                if (!confirmed && SENSITIVE.containsMatchIn(payload.toString())) return "password"
                service.typeText(payload.optString("text"), payload.optString("field").ifBlank { null }, confirmed)
            }
            "scroll" -> {
                service.scroll(payload.optString("direction") != "up")
                null
            }
            "key" -> service.press(payload.optString("key"))
            "read" -> null
            else -> "That phone action isn't supported."
        }
    }

    private fun report(id: Int, ok: Boolean, screen: JSONObject?, error: String, cancelled: Boolean = false) {
        confirms.remove(id)
        getSystemService(NotificationManager::class.java).cancel(CONFIRM_BASE + (id % 1000))
        io.execute {
            AgentApi.post(
                this,
                "/api/phone/result",
                JSONObject().put("id", id).put("ok", ok).put("cancelled", cancelled).put("error", error).put("screen", screen),
            )
        }
    }

    private fun ask(action: JSONObject) {
        val id = action.optInt("id")
        val summary = summary(action)
        val notification = NotificationCompat.Builder(this, CONFIRM_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_bot)
            .setContentTitle(getString(R.string.phone_confirm_title))
            .setContentText(summary)
            .setStyle(NotificationCompat.BigTextStyle().bigText(summary))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .addAction(0, getString(R.string.phone_confirm), servicePending(ACTION_CONFIRM, id))
            .addAction(0, getString(R.string.phone_deny), servicePending(ACTION_DENY, id))
            .build()
        getSystemService(NotificationManager::class.java).notify(CONFIRM_BASE + (id % 1000), notification)
        onPrompt?.invoke(id, summary)
    }

    private fun summary(action: JSONObject): String {
        val payload = action.optJSONObject("payload")
        val target = payload?.optString("app").orEmpty().ifBlank { payload?.optString("text").orEmpty() }.ifBlank { payload?.optString("key").orEmpty() }
        val kind = action.optString("kind")
        return getString(R.string.phone_confirm_body, kind, target)
    }

    private fun confirm(id: Int) {
        val action = confirms.remove(id) ?: return
        getSystemService(NotificationManager::class.java).cancel(CONFIRM_BASE + (id % 1000))
        io.execute { runAction(action, confirmed = true) }
    }

    private fun deny(id: Int) {
        report(id, false, null, "You declined it.", cancelled = true)
    }

    private fun halt() {
        halted.set(true)
        haltedPublic = true
        val ids = confirms.keys.toList()
        confirms.clear()
        val manager = getSystemService(NotificationManager::class.java)
        ids.forEach { manager.cancel(CONFIRM_BASE + (it % 1000)) }
        refresh()
        io.execute { AgentApi.post(this, "/api/phone/stop", JSONObject()) }
    }

    private fun resume() {
        halted.set(false)
        haltedPublic = false
        refresh()
        io.execute { AgentApi.post(this, "/api/phone/resume", JSONObject()) }
    }

    private fun refresh() {
        if (!posted) return
        startForeground(ONGOING_ID, notification(halted.get()), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    }

    private fun notification(stopped: Boolean): Notification {
        val text = getString(if (stopped) R.string.phone_notif_stopped else R.string.phone_notif_running)
        val toggle = if (stopped) {
            NotificationCompat.Action(0, getString(R.string.phone_resume), servicePending(ACTION_RESUME, 0))
        } else {
            NotificationCompat.Action(0, getString(R.string.action_stop), servicePending(ACTION_STOP, 0))
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_bot)
            .setContentTitle(getString(R.string.phone_notif_title))
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openApp())
            .addAction(toggle)
            .build()
    }

    private fun servicePending(action: String, id: Int): PendingIntent {
        val intent = Intent(this, PhoneControlService::class.java).apply {
            this.action = action
            putExtra(EXTRA_ID, id)
        }
        return PendingIntent.getService(this, action.hashCode() + id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun openApp(): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    companion object {
        const val CHANNEL_ID = "phone_control"
        const val CONFIRM_CHANNEL = "phone_confirm"
        private const val ONGOING_ID = 4201
        private const val CONFIRM_BASE = 4300
        private const val ACTION_START = "bot.personal.agent.PHONE_START"
        private const val ACTION_STOP = "bot.personal.agent.PHONE_STOP"
        private const val ACTION_RESUME = "bot.personal.agent.PHONE_RESUME"
        private const val ACTION_CONFIRM = "bot.personal.agent.PHONE_CONFIRM"
        private const val ACTION_DENY = "bot.personal.agent.PHONE_DENY"
        private const val EXTRA_ID = "id"
        private val SENSITIVE = Regex("bank|chase|venmo|paypal|cash\\s*app|coinbase|password|passcode|\\bsend\\b|\\bpay\\b|payment|delete|uninstall|transfer", RegexOption.IGNORE_CASE)

        @Volatile
        var running: Boolean = false
            private set

        @Volatile
        var haltedPublic: Boolean = false

        var onPrompt: ((id: Int, summary: String) -> Unit)? = null

        fun start(context: Context) {
            context.startForegroundService(Intent(context, PhoneControlService::class.java).setAction(ACTION_START))
        }

        fun stop(context: Context) {
            context.startService(Intent(context, PhoneControlService::class.java).setAction(ACTION_STOP))
        }

        fun resume(context: Context) {
            context.startService(Intent(context, PhoneControlService::class.java).setAction(ACTION_RESUME))
        }

        fun confirm(context: Context, id: Int) {
            context.startService(Intent(context, PhoneControlService::class.java).setAction(ACTION_CONFIRM).putExtra(EXTRA_ID, id))
        }

        fun deny(context: Context, id: Int) {
            context.startService(Intent(context, PhoneControlService::class.java).setAction(ACTION_DENY).putExtra(EXTRA_ID, id))
        }
    }
}
