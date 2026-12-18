package bot.personal.agent

import android.content.Context
import android.webkit.CookieManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object AgentApi {
    fun get(context: Context, path: String): JSONObject? = request(context, "GET", path, null)

    fun post(context: Context, path: String, body: JSONObject): JSONObject? = request(context, "POST", path, body)

    private fun request(context: Context, method: String, path: String, body: JSONObject?): JSONObject? {
        val server = ServerSettings.get(context).trimEnd('/')
        if (server.isEmpty()) return null
        val connection = (URL(server + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 12_000
            readTimeout = 20_000
            instanceFollowRedirects = false
            setRequestProperty("accept", "application/json")
            setRequestProperty("user-agent", "PersonalAgentAndroid/1.2")
            val cookie = readCookie(server)
            if (!cookie.isNullOrBlank()) setRequestProperty("cookie", cookie)
            if (body != null) {
                doOutput = true
                setRequestProperty("content-type", "application/json; charset=utf-8")
            }
        }
        return try {
            if (body != null) {
                connection.outputStream.use { stream ->
                    stream.write(body.toString().toByteArray(Charsets.UTF_8))
                }
            }
            val stream = if (connection.responseCode in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (text.isBlank()) JSONObject() else JSONObject(text)
        } catch (_: Exception) {
            null
        } finally {
            connection.disconnect()
        }
    }

    private fun readCookie(server: String): String? {
        val manager = CookieManager.getInstance()
        manager.flush()
        return manager.getCookie(server) ?: manager.getCookie("$server/")
    }
}

object ReminderPoller {
    private const val KEY = "notification_cursor"

    fun poll(context: Context) {
        synchronized(this) {
            val prefs = context.getSharedPreferences(ServerSettings.PREFS, Context.MODE_PRIVATE)
            val after = prefs.getInt(KEY, 0)
            val payload = AgentApi.get(context, "/api/notifications?after=$after") ?: return
            val list = payload.optJSONArray("notifications") ?: return
            var cursor = after
            val manager = context.getSystemService(android.app.NotificationManager::class.java)
            for (index in 0 until list.length()) {
                val item = list.optJSONObject(index) ?: continue
                val id = item.optInt("id")
                if (id <= cursor && id <= after) continue
                cursor = maxOf(cursor, id)
                val title = item.optString("title").ifBlank { context.getString(R.string.reminder_title) }
                val body = item.optString("body")
                val open = android.app.PendingIntent.getActivity(
                    context,
                    6100 + (id % 1000),
                    android.content.Intent(context, MainActivity::class.java).apply {
                        flags = android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP or android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP
                    },
                    android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
                )
                val notification = androidx.core.app.NotificationCompat.Builder(context, ReminderPoller.CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_stat_bot)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(androidx.core.app.NotificationCompat.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setContentIntent(open)
                    .build()
                manager.notify(6000 + (id % 10000), notification)
            }
            if (cursor != after) prefs.edit().putInt(KEY, cursor).apply()
        }
    }

    const val CHANNEL_ID = "reminders"
}
