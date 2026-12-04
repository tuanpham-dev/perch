package dev.perch.app

import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

/**
 * Firebase-backed [PushBackend]. This file only compiles when
 * `google-services.json` was present at build time — app/build.gradle adds
 * `src/push/java` as a source set (and the Firebase dependency) only in that
 * case, and [Push] loads this class reflectively.
 */
class PushManagerImpl(context: Context) : PushBackend {

    private val messaging: FirebaseMessaging

    init {
        // FirebaseInitProvider normally initializes FirebaseApp from the
        // google-services plugin's generated resources. Verify explicitly so a
        // broken/missing config degrades to "push disabled" instead of a
        // crash on first FCM call.
        if (FirebaseApp.getApps(context).isEmpty()) {
            throw IllegalStateException("FirebaseApp not initialized")
        }
        messaging = FirebaseMessaging.getInstance()
    }

    override fun fetchToken(callback: (String?) -> Unit) {
        messaging.token.addOnCompleteListener { task ->
            if (task.isSuccessful) {
                callback(task.result)
            } else {
                Log.w(TAG, "FCM token fetch failed", task.exception)
                callback(null)
            }
        }
    }

    private companion object {
        const val TAG = "PerchPushBackend"
    }
}
