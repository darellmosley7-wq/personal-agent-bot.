package bot.personal.agent

object LookListenHub {
    @Volatile
    var state: String = "idle"

    @Volatile
    var sessionKey: String = ""

    var onState: ((String) -> Unit)? = null

    fun publish(next: String, key: String = sessionKey) {
        state = next
        sessionKey = key
        onState?.invoke(next)
    }
}
