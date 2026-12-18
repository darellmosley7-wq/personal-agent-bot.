package bot.personal.agent

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.webkit.CookieManager

class AgentApp : Application() {
    override fun onCreate() {
        super.onCreate()
        CookieManager.getInstance().setAcceptCookie(true)
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(
                LookListenService.CHANNEL_ID,
                getString(R.string.notif_channel),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = getString(R.string.notif_channel_desc)
                setShowBadge(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(
                PhoneControlService.CHANNEL_ID,
                getString(R.string.phone_channel),
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = getString(R.string.phone_channel_desc)
                setShowBadge(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(
                PhoneControlService.CONFIRM_CHANNEL,
                getString(R.string.phone_confirm_channel),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply { description = getString(R.string.phone_confirm_channel_desc) },
        )
        manager.createNotificationChannel(
            NotificationChannel(
                ReminderPoller.CHANNEL_ID,
                getString(R.string.reminder_channel),
                NotificationManager.IMPORTANCE_HIGH,
            ).apply { description = getString(R.string.reminder_channel_desc) },
        )
    }
}
