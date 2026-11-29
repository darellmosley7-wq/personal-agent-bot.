package bot.personal.agent

import android.content.Context
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class ObservationUploader(context: Context) {
    private val appContext = context.applicationContext

    fun post(sessionKey: String, status: String, frames: JSONArray, cues: JSONArray): Int {
        val server = ServerSettings.get(appContext).trimEnd('/')
        if (server.isEmpty() || sessionKey.isEmpty()) return 0
        val connection = (URL("$server/api/observe").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 15_000
            readTimeout = 30_000
            doOutput = true
            instanceFollowRedirects = false
            setRequestProperty("content-type", "application/json; charset=utf-8")
            setRequestProperty("accept", "application/json")
            setRequestProperty("user-agent", "PersonalAgentAndroid/1.0")
            val cookie = readCookie(server)
            if (!cookie.isNullOrBlank()) setRequestProperty("cookie", cookie)
        }
        val body = JSONObject()
            .put("sessionKey", sessionKey)
            .put("status", status)
            .put("frames", frames)
            .put("cues", cues)
        return try {
            connection.outputStream.use { stream ->
                stream.write(body.toString().toByteArray(Charsets.UTF_8))
            }
            connection.responseCode
        } catch (_: Exception) {
            0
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
