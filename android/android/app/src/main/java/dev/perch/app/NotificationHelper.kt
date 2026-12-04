package dev.perch.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Posts FCM messages as system notifications (spec R9). Pure Android — no
 * Firebase imports — so it compiles in push-less builds too.
 *
 * Every server notification is meant for the user: the server sends data-only
 * messages `{title, body, pane, server}`, and we always render a visible
 * notification on the `perch` channel. Tapping it launches [MainActivity]
 * with [EXTRA_SERVER] set to the payload's `server` field; MainActivity owns
 * the three-way routing (saved server → active server → connect page).
 */
object NotificationHelper {

    const val CHANNEL_ID = "perch"
    const val CHANNEL_NAME = "Perch notifications"
    const val ACTION_NOTIFICATION_TAP = "dev.perch.app.action.NOTIFICATION_TAP"
    const val EXTRA_SERVER = "dev.perch.app.extra.SERVER"

    private const val TAG = "PerchNotify"

    /** Create the `perch` channel at IMPORTANCE_HIGH. Idempotent. */
    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH)
                    .apply {
                        description = "Agent, command, and extension notifications from your Perch server"
                    }
            )
        }
    }

    /**
     * Post one notification for an FCM data payload. [data] is RemoteMessage's
     * string map (`title`, `body`, `pane`, `server`). Safe to call from the
     * FCM service thread.
     */
    fun post(context: Context, data: Map<String, String>) {
        ensureChannel(context)

        // Android 13+ requires the runtime permission; MainActivity requests
        // it at launch. Drop rather than crash if it isn't granted.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                context, android.Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            Log.w(TAG, "POST_NOTIFICATIONS not granted; dropping notification")
            return
        }

        val prefs = Prefs(context)
        val payloadServer = data["server"]
            ?.let { Prefs.normalizeUrl(it) }
            ?.takeIf { it.isNotEmpty() }
        // Subtitle identifies the server by its saved name (like the desktop
        // app), falling back to the payload URL, the active server, or a
        // generic label (spec R9).
        val serverLabel = payloadServer?.let { prefs.server(it)?.name ?: it }
            ?: prefs.activeServer()?.name
            ?: "Perch"

        val title = data["title"]?.takeIf { it.isNotBlank() } ?: "Perch"
        val body = data["body"] ?: ""

        val intent = Intent(context, MainActivity::class.java).apply {
            action = ACTION_NOTIFICATION_TAP
            // May be null — putExtra(String, String?) accepts null and
            // getStringExtra then returns null, which routing treats as
            // "no payload server".
            putExtra(EXTRA_SERVER, data["server"])
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val notificationId = notificationId(data, serverLabel)
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(context.applicationInfo.icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setSubText(serverLabel)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(notificationId, notification)
        } catch (e: SecurityException) {
            Log.w(TAG, "notify failed", e)
        }
    }

    /** Stable per-message id: identical payloads collapse into one notification. */
    private fun notificationId(data: Map<String, String>, serverLabel: String): Int {
        val key = listOf(
            serverLabel,
            data["title"],
            data["body"],
            data["pane"],
        ).joinToString("|") { it ?: "" }
        return (key.hashCode() and Int.MAX_VALUE)
    }
}
