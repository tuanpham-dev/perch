package dev.perch.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/**
 * One saved Perch server. [name] is the human-friendly label shown in the top
 * bar and notifications (the desktop app asks for one too); [token] is the
 * optional AUTH_TOKEN credential used both for the `?token=` bootstrap and the
 * `x-auth-token` header on push API calls.
 */
data class ServerEntry(
    val name: String,
    val url: String,
    val token: String?,
    val notificationsEnabled: Boolean,
)

/**
 * SharedPreferences-backed persistence for the Android shell:
 *  - the saved-server registry (url, auth token, per-server notifications flag)
 *  - which saved server is active (last used — spec R2)
 *  - a stable per-install [deviceId] used to correlate FCM registrations
 *
 * All access is synchronous and thread-safe enough for the JS bridge thread and
 * FCM service callbacks; SharedPreferences handles its own locking.
 */
class Prefs(context: Context) {

    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** Stable random UUID generated on first access and persisted forever. */
    fun deviceId(): String {
        prefs.getString(KEY_DEVICE_ID, null)?.let { return it }
        val id = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_DEVICE_ID, id).apply()
        return id
    }

    /** All saved servers in insertion order. */
    fun servers(): List<ServerEntry> {
        val raw = prefs.getString(KEY_SERVERS, "[]") ?: "[]"
        val array = try {
            JSONArray(raw)
        } catch (e: Exception) {
            return emptyList() // corrupted prefs — treat as no saved servers
        }
        return (0 until array.length()).mapNotNull { i ->
            val o = array.optJSONObject(i) ?: return@mapNotNull null
            val url = o.optString("url", "")
            if (url.isBlank()) return@mapNotNull null
            // JSONObject.optString turns JSON null into the literal string
            // "null", which would then be sent as a real `?token=null` and an
            // x-auth-token header. isNull keeps a missing token missing.
            val token = if (o.isNull("token")) null else o.optString("token", "").ifBlank { null }
            ServerEntry(
                name = o.optString("name", "").trim().ifBlank { defaultName(url) },
                url = url,
                token = token,
                notificationsEnabled = o.optBoolean("notificationsEnabled", true),
            )
        }
    }

    fun server(url: String): ServerEntry? = servers().firstOrNull { it.url == normalizeUrl(url) }

    /**
     * Insert or update a server.
     *
     * @param token new auth token; `null` leaves the stored token unchanged
     *              (use [clearToken] to remove one). New servers get no token.
     * @param notificationsEnabled `null` leaves the flag unchanged; new servers
     *              default to `true` (spec R11 — on by default once connected).
     * @param name new display name; `null`/blank leaves it unchanged, and a new
     *              server gets [defaultName] from its URL.
     */
    fun saveServer(
        url: String,
        token: String?,
        notificationsEnabled: Boolean?,
        name: String? = null,
    ): ServerEntry {
        val normalized = normalizeUrl(url)
        require(normalized.isNotEmpty()) { "server url must not be blank" }
        val list = servers().toMutableList()
        val idx = list.indexOfFirst { it.url == normalized }
        val existing = if (idx >= 0) list[idx] else null
        val entry = ServerEntry(
            name = name?.trim()?.ifBlank { null } ?: existing?.name ?: defaultName(normalized),
            url = normalized,
            token = token?.ifBlank { null } ?: existing?.token,
            notificationsEnabled = notificationsEnabled ?: existing?.notificationsEnabled ?: true,
        )
        if (idx >= 0) list[idx] = entry else list.add(entry)
        writeServers(list)
        return entry
    }

    /** Remove a server's stored auth token (keeps the server entry). */
    fun clearToken(url: String) {
        val normalized = normalizeUrl(url)
        val list = servers().map {
            if (it.url == normalized) it.copy(token = null) else it
        }
        writeServers(list)
    }

    /** Remove a saved server entirely. Returns true if it existed. */
    fun removeServer(url: String): Boolean {
        val normalized = normalizeUrl(url)
        val list = servers().toMutableList()
        val removed = list.removeAll { it.url == normalized }
        if (removed) {
            writeServers(list)
            if (activeUrl() == normalized) setActiveUrl(null)
        }
        return removed
    }

    /** URL of the active (last-used) server, or null when none is set. */
    fun activeUrl(): String? = prefs.getString(KEY_ACTIVE_URL, null)

    fun activeServer(): ServerEntry? = activeUrl()?.let { url -> servers().firstOrNull { it.url == url } }

    fun setActiveUrl(url: String?) {
        val normalized = url?.let { normalizeUrl(it) }?.takeIf { it.isNotEmpty() }
        prefs.edit().putString(KEY_ACTIVE_URL, normalized).apply()
    }

    /** Whether the server-name bar is collapsed to its small handle. */
    fun topBarCollapsed(): Boolean = prefs.getBoolean(KEY_TOP_BAR_COLLAPSED, false)

    fun setTopBarCollapsed(collapsed: Boolean) {
        prefs.edit().putBoolean(KEY_TOP_BAR_COLLAPSED, collapsed).apply()
    }

    // ---- FCM token + registration tracking (T2.5) ---------------------------

    /** Current FCM registration token, or null before the first successful fetch. */
    fun fcmToken(): String? = prefs.getString(KEY_FCM_TOKEN, null)

    fun setFcmToken(token: String?) {
        prefs.edit().putString(KEY_FCM_TOKEN, token).apply()
    }

    /**
     * The `(serverUrl, token)` pair currently registered with a Perch server —
     * both null when nothing is registered. Tracked separately from
     * [fcmToken] so unregister-on-switch/remove/toggle-off (spec R6) targets
     * exactly the server+token that was registered, exactly once.
     */
    fun registeredFcmServerUrl(): String? = prefs.getString(KEY_FCM_REGISTERED_URL, null)

    fun registeredFcmToken(): String? = prefs.getString(KEY_FCM_REGISTERED_TOKEN, null)

    fun setFcmRegistration(serverUrl: String?, token: String?) {
        prefs.edit()
            .putString(KEY_FCM_REGISTERED_URL, serverUrl)
            .putString(KEY_FCM_REGISTERED_TOKEN, token)
            .apply()
    }

    private fun writeServers(list: List<ServerEntry>) {
        val array = JSONArray()
        for (entry in list) {
            array.put(
                JSONObject()
                    .put("name", entry.name)
                    .put("url", entry.url)
                    .put("token", entry.token ?: JSONObject.NULL)
                    .put("notificationsEnabled", entry.notificationsEnabled)
            )
        }
        prefs.edit().putString(KEY_SERVERS, array.toString()).apply()
    }

    companion object {
        private const val PREFS_NAME = "perch_prefs"
        private const val KEY_SERVERS = "servers"
        private const val KEY_ACTIVE_URL = "active_server_url"
        private const val KEY_TOP_BAR_COLLAPSED = "top_bar_collapsed"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_FCM_TOKEN = "fcm_token"
        private const val KEY_FCM_REGISTERED_URL = "fcm_registered_server_url"
        private const val KEY_FCM_REGISTERED_TOKEN = "fcm_registered_token"

        /** Canonical form used for storage and comparison: trimmed, no trailing slash. */
        fun normalizeUrl(url: String): String = url.trim().trimEnd('/')

        /**
         * A friendly label for a server that was saved without one (older
         * app versions and hand-written prefs): the first host label for a
         * multi-label DNS name ("perch-home.zonkey-spectrum.ts.net" →
         * "perch-home"), otherwise the host itself (IPs, "perch.local").
         */
        fun defaultName(url: String): String {
            val host = try {
                java.net.URI(normalizeUrl(url)).host
            } catch (e: Exception) {
                null
            } ?: return normalizeUrl(url)
            if (host.startsWith("[") || host.matches(Regex("""\d{1,3}(\.\d{1,3}){3}"""))) return host
            val parts = host.split('.')
            return if (parts.size > 2) parts.first().ifBlank { host } else host
        }
    }
}
