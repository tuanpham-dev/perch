package dev.perch.app

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Receives FCM messages. The Perch server sends DATA-ONLY messages carrying
 * `{title, body, pane, server}`; every one is meant for the user, so we always
 * post a system notification (spec R9). Posting natively — rather than
 * forwarding to JS — works even when the app process was dead and the WebView
 * isn't running.
 *
 * Only compiled when `google-services.json` was bundled (see app/build.gradle);
 * the manifest declares this service unconditionally, which is safe because
 * nothing ever starts it in push-less builds.
 */
class PushFcmService : FirebaseMessagingService() {

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        if (data.isNotEmpty()) {
            NotificationHelper.post(this, data)
            return
        }
        // Defensive: our server never sends notification-style messages, but
        // if one arrives, surface its title/body anyway — `server` then falls
        // back to the active server in NotificationHelper/MainActivity.
        val notification = message.notification
        if (notification != null) {
            NotificationHelper.post(
                this,
                mapOf(
                    "title" to (notification.title ?: "Perch"),
                    "body" to (notification.body ?: ""),
                )
            )
        }
    }

    override fun onNewToken(token: String) {
        Push.onTokenRefreshed(this, token)
    }
}
