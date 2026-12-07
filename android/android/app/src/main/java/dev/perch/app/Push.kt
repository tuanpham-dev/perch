package dev.perch.app

import android.content.Context
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * FCM registration & message fan-out for the Perch shell (T2.5; spec R5–R11).
 *
 * All Firebase access sits behind [PushBackend], loaded reflectively: the
 * implementation only exists in builds that bundled `google-services.json`
 * (see app/build.gradle). Without it [init] leaves the backend null and every
 * entry point is a no-op, so the app still runs — push disabled (spec R13).
 *
 * Threading: [init], [onTokenRefreshed], [syncRegistration], and the
 * [PerchBridge.Listener] callbacks may arrive on any thread. All prefs reads
 * and blocking [ApiClient] calls run on a single background executor.
 */
object Push {

    private const val TAG = "PerchPush"
    private const val BACKEND_CLASS = "dev.perch.app.PushManagerImpl"

    /** Short timeout for unregister calls — spec R6: warn on failure, no retry. */
    private const val UNREGISTER_TIMEOUT_MS = 5_000

    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "perch-push").apply { isDaemon = true }
    }

    /** Minimum gap between server-side registration checks (app resumes). */
    private const val VERIFY_INTERVAL_MS = 5 * 60 * 1000L

    private val api = ApiClient()

    /** Executor-thread only: when [verifyRegistration] last asked the server. */
    private var lastVerifiedAt = 0L

    @Volatile private var appContext: Context? = null
    @Volatile private var backend: PushBackend? = null
    @Volatile private var backendLoaded = false

    /** True when a Firebase backend was found (google-services.json was bundled). */
    val enabled: Boolean get() = backend != null

    /**
     * Initialize push for the process. Safe to call repeatedly and from any
     * thread — MainActivity.onCreate and the FCM service (which can start the
     * process without an activity) both call it. Fetches the current token on
     * every init, covering first launch, process restart, and token rotation.
     */
    fun init(context: Context) {
        executor.execute {
            if (!backendLoaded) {
                backendLoaded = true
                appContext = context.applicationContext
                backend = loadBackend(appContext!!)
                if (backend == null) {
                    Log.i(TAG, "no push backend — google-services.json not bundled; push disabled")
                }
            }
            backend?.fetchToken { token ->
                if (!token.isNullOrEmpty()) executor.execute { onToken(token) }
            }
        }
    }

    /**
     * Called by `PushFcmService` when FCM rotates the registration token.
     * [context] lets a push-started process (no activity yet) initialize.
     */
    fun onTokenRefreshed(context: Context, token: String) {
        init(context)
        executor.execute { onToken(token) }
    }

    /**
     * Re-evaluate which server (if any) the FCM token should be registered
     * with, after any prefs change: notifications toggle, active-server
     * switch, server removal, or a notification tap that changed the active
     * server. Converges to spec R5/R6/R11 — the token is registered with the
     * active server only when that server's notifications are enabled, and a
     * previously registered `(serverUrl, token)` pair that no longer matches
     * is unregistered exactly once.
     */
    fun syncRegistration() {
        executor.execute {
            appContext?.let { reconcile(Prefs(it)) }
        }
    }

    /**
     * Called when the app comes to the foreground. Local prefs alone can't
     * tell whether the server still holds our token — it may have pruned it,
     * lost or reset push.json, been reinstalled, or been offline when we last
     * tried to register. So: retry a register that never succeeded, and (at
     * most every [VERIFY_INTERVAL_MS]) ask the active server's
     * `/api/push/fcm/status`; when it answers `registered:false`, forget the
     * local record and register again.
     */
    fun verifyRegistration() {
        executor.execute {
            val context = appContext ?: return@execute
            if (backend == null) return@execute
            val prefs = Prefs(context)
            val token = prefs.fcmToken() ?: return@execute
            val active = prefs.activeServer()
            if (active == null || !active.notificationsEnabled) return@execute

            val upToDate = prefs.registeredFcmServerUrl() == active.url &&
                prefs.registeredFcmToken() == token
            if (!upToDate) {
                // A previous register failed (or never ran) — try again.
                reconcile(prefs)
                return@execute
            }

            val now = SystemClock.elapsedRealtime()
            if (lastVerifiedAt != 0L && now - lastVerifiedAt < VERIFY_INTERVAL_MS) return@execute
            val status = api.fcmStatus(active.url, active.token, prefs.deviceId())
            if (!status.ok) return@execute // offline/unauthorized: try on a later resume
            lastVerifiedAt = now
            val registered = try {
                JSONObject(status.body).optBoolean("registered", true)
            } catch (e: Exception) {
                true
            }
            if (!registered) {
                Log.i(TAG, "${active.url} no longer has this device's FCM token; registering again")
                prefs.setFcmRegistration(null, null)
                registerWithRetry(prefs, active, token)
            }
        }
    }

    // ---- internals (executor thread only) ------------------------------------

    private fun loadBackend(context: Context): PushBackend? = try {
        Class.forName(BACKEND_CLASS)
            .getDeclaredConstructor(Context::class.java)
            .newInstance(context) as PushBackend
    } catch (t: Throwable) {
        Log.w(TAG, "push backend unavailable", t)
        null
    }

    /** Persist the token, then converge registration state with prefs. */
    private fun onToken(token: String) {
        val context = appContext ?: return
        val prefs = Prefs(context)
        prefs.setFcmToken(token)
        reconcile(prefs)
    }

    private fun reconcile(prefs: Prefs) {
        val token = prefs.fcmToken() ?: return
        val active = prefs.activeServer()
        val registeredUrl = prefs.registeredFcmServerUrl()
        val registeredToken = prefs.registeredFcmToken()

        if (active == null || !active.notificationsEnabled) {
            // No eligible server: drop any stale registration once (R6/R11).
            if (registeredUrl != null && registeredToken != null) {
                unregisterOnce(prefs, registeredUrl, registeredToken)
            }
            return
        }

        val upToDate = registeredUrl == active.url && registeredToken == token
        if (!upToDate && registeredUrl != null && registeredToken != null) {
            // Registered for another server or a rotated-away token: clean up
            // once, then register the current pair below.
            unregisterOnce(prefs, registeredUrl, registeredToken)
        }
        if (!upToDate) {
            registerWithRetry(prefs, active, token)
        }
    }

    /** POST register, retrying once on any failure (spec R5). */
    private fun registerWithRetry(prefs: Prefs, server: ServerEntry, token: String) {
        val deviceId = prefs.deviceId()
        var result = api.registerFcmToken(server.url, server.token, token, deviceId)
        if (!result.ok) {
            Log.w(TAG, "fcm register with ${server.url} failed (HTTP ${result.code}); retrying once")
            result = api.registerFcmToken(server.url, server.token, token, deviceId)
        }
        if (result.ok) {
            prefs.setFcmRegistration(server.url, token)
        } else {
            Log.w(TAG, "fcm register with ${server.url} failed after retry (HTTP ${result.code})")
        }
    }

    /**
     * POST unregister exactly once: the registration record is cleared BEFORE
     * the call so no later event can fire it again. Failures are logged only —
     * spec R6: short timeout, warning, no retry; the server's dead-token
     * pruning is the backstop.
     */
    private fun unregisterOnce(prefs: Prefs, serverUrl: String, token: String) {
        prefs.setFcmRegistration(null, null)
        // The server entry may already be gone (server removed) — then no
        // credential is stored and no x-auth-token header is sent; dead-token
        // pruning covers that case.
        val authToken = prefs.server(serverUrl)?.token
        val result = api.unregisterFcmToken(serverUrl, authToken, token, UNREGISTER_TIMEOUT_MS)
        if (!result.ok) {
            Log.w(TAG, "fcm unregister from $serverUrl failed (HTTP ${result.code})")
        }
    }
}
