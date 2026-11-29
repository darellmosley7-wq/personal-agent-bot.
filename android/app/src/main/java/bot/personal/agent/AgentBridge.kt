package bot.personal.agent

import android.webkit.JavascriptInterface

class AgentBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun startLookListen() {
        activity.runOnUiThread { activity.beginLookListen() }
    }

    @JavascriptInterface
    fun stopLookListen() {
        activity.runOnUiThread { LookListenService.stop(activity) }
    }

    @JavascriptInterface
    fun pauseLookListen() {
        activity.runOnUiThread { LookListenService.pause(activity) }
    }

    @JavascriptInterface
    fun state(): String = LookListenHub.state

    @JavascriptInterface
    fun sessionKey(): String = LookListenHub.sessionKey
}
