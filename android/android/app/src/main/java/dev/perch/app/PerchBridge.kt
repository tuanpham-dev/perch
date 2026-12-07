package dev.perch.app

import android.content.Context
import android.net.Uri
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/**
 * The `window.perchNative` JavascriptInterface injected into the app's WebView.
 *
 * Contract (consumed by the bundled connect page — T2.3 — and the remote
 * client's settings toggle — T3.x):
 *
 *  - `listServers(): String`            → JSON array of
 *      `{name, url, hasToken, notificationsEnabled, active}`. Auth tokens are
 *      never returned — only `hasToken` — so a page that somehow gets the bridge
 *      on a non-Perch origin cannot exfiltrate credentials.
 *  - `saveServer(json: String): String` → accepts `{name?, url, token?, notificationsEnabled?}`.
 *      `name` absent/blank = keep the stored name (a new server derives one from
 *      the URL). `token` absent = keep stored token; `token: ""`/`null` = clear it.
 *      `notificationsEnabled` absent = keep/default(true for new servers).
 *      Returns `{ok, server:{name, url, hasToken, notificationsEnabled}}` or `{ok:false, error}`.
 *  - `removeServer(url): String`        → `{ok:true}` / `{ok:false, error}`.
 *  - `setActiveServer(url): String`     → `{ok:true}` / `{ok:false, error}`.
 *      Only already-saved servers can become active.
 *  - `openServer(url): String`          → makes a saved server active and loads
 *      it natively, with its stored token appended (the page never sees the
 *      token). `{ok:true}` / `{ok:false, error}`.
 *  - `deviceId(): String`               → stable UUID for this install.
 *  - `notificationsEnabled(): String`   → JSON `{enabled, serverUrl}` for the
 *      **active** server (`serverUrl` null / `enabled` false when none).
 *  - `setNotificationsEnabled(enabled): String` → toggles the flag on the
 *      **active** server; `{ok:true, ...}` / `{ok:false, error}`.
 *
 * IMPORTANT — callers: `addJavascriptInterface` exposes this object to EVERY
 * page the WebView loads, including any third-party page a link leads to.
 * Each method therefore checks the calling page's origin ([pageUrl]):
 *  - the bundled app origin (the connect page) may call everything;
 *  - a saved server's origin may only read [deviceId], and only the ACTIVE
 *    server's origin may read/flip its notifications toggle (what the remote
 *    client's Settings needs);
 *  - any other origin gets `{ok:false, error:"not allowed"}` (`""` / `[]`
 *    for the non-JSON-object methods).
 * The check is by main-frame URL, so an iframe inside a trusted page shares
 * that page's access.
 *
 * IMPORTANT — threading: @JavascriptInterface methods run on a private
 * "JavaBridge" background thread, NOT the main thread. They do no network I/O.
 *
 * IMPORTANT — registration hook: `setNotificationsEnabled`, `setActiveServer`,
 * and `removeServer` deliberately perform NO network calls. T2.5 plugs a
 * [Listener] into [listener] to perform the FCM register/unregister work
 * (spec R5/R6/R11). All listener callbacks fire on the JavaBridge thread —
 * implementations must marshal to whatever thread they need.
 */
class PerchBridge(context: Context) {

    private val prefs = Prefs(context)

    /** Set by T2.5 (FCM registration). Null = push side-effects disabled. */
    var listener: Listener? = null

    /**
     * Returns the WebView's current main-frame URL (the page making the call).
     * Set by MainActivity; null (or a null result) denies every call.
     */
    var pageUrl: (() -> String?)? = null

    /** scheme://host[:port] of the bundled connect page. */
    var appOrigin: String? = null

    /** Loads a saved server natively (token appended). Set by MainActivity. */
    var openServerHandler: ((ServerEntry) -> Unit)? = null

    private enum class Caller { APP, ACTIVE_SERVER, SAVED_SERVER, OTHER }

    private fun caller(): Caller {
        val origin = originOf(pageUrl?.invoke()) ?: return Caller.OTHER
        if (origin == originOf(appOrigin)) return Caller.APP
        if (origin == originOf(prefs.activeUrl())) return Caller.ACTIVE_SERVER
        if (prefs.servers().any { originOf(it.url) == origin }) return Caller.SAVED_SERVER
        return Caller.OTHER
    }

    private fun appOnly(): Boolean = caller() == Caller.APP

    interface Listener {
        /** Per-server notifications toggle flipped via the bridge or connect page. */
        fun onNotificationsToggled(server: ServerEntry, enabled: Boolean)

        /** Active server changed (or cleared). Fires only when the value actually changes. */
        fun onActiveServerChanged(previousUrl: String?, newUrl: String?)

        /** A saved server was removed (its FCM token should be unregistered once). */
        fun onServerRemoved(url: String)
    }

    // ---- JS-callable surface -------------------------------------------------

    @JavascriptInterface
    fun listServers(): String {
        if (!appOnly()) return "[]"
        val active = prefs.activeUrl()
        val array = JSONArray()
        for (entry in prefs.servers()) {
            array.put(serverJson(entry, active == entry.url))
        }
        return array.toString()
    }

    @JavascriptInterface
    fun saveServer(json: String): String {
        if (!appOnly()) return denied()
        val obj = try {
            JSONObject(json)
        } catch (e: Exception) {
            return error("invalid JSON")
        }
        val url = obj.optString("url", "")
        if (url.isBlank()) return error("missing url")

        val tokenProvided = obj.has("token")
        // optString turns a JSON null into the text "null" — check isNull first.
        val token = if (tokenProvided && !obj.isNull("token")) {
            obj.optString("token", "").ifBlank { null }
        } else {
            null
        }
        val notifications = if (obj.has("notificationsEnabled")) {
            obj.optBoolean("notificationsEnabled", true)
        } else {
            null
        }
        val name = if (obj.has("name")) obj.optString("name", "").trim().ifBlank { null } else null

        val normalized = Prefs.normalizeUrl(url)
        val before = prefs.server(normalized)
        val entry = try {
            prefs.saveServer(normalized, token, notifications, name)
        } catch (e: Exception) {
            return error(e.message ?: "save failed")
        }
        // Explicit blank/null token in the payload clears the stored credential.
        if (tokenProvided && token == null) prefs.clearToken(entry.url)

        val saved = prefs.server(entry.url) ?: entry.copy(token = null)
        // Fire the toggle listener only when the flag actually changed (or a
        // new server was saved with an explicit value) — avoids spurious
        // unregister/register cycles when the page re-saves a server.
        if (notifications != null &&
            (before == null || before.notificationsEnabled != saved.notificationsEnabled)
        ) {
            listener?.onNotificationsToggled(saved, saved.notificationsEnabled)
        }
        return JSONObject()
            .put("ok", true)
            .put("server", serverJson(saved, prefs.activeUrl() == saved.url))
            .toString()
    }

    @JavascriptInterface
    fun removeServer(url: String): String {
        if (!appOnly()) return denied()
        val normalized = Prefs.normalizeUrl(url)
        if (prefs.removeServer(normalized)) {
            listener?.onServerRemoved(normalized)
            return JSONObject().put("ok", true).toString()
        }
        return error("server not found")
    }

    @JavascriptInterface
    fun setActiveServer(url: String): String {
        if (!appOnly()) return denied()
        val normalized = Prefs.normalizeUrl(url)
        if (prefs.server(normalized) == null) return error("server not found")
        val previous = prefs.activeUrl()
        if (previous != normalized) {
            prefs.setActiveUrl(normalized)
            listener?.onActiveServerChanged(previous, normalized)
        }
        return JSONObject().put("ok", true).toString()
    }

    @JavascriptInterface
    fun openServer(url: String): String {
        if (!appOnly()) return denied()
        val result = setActiveServer(url)
        if (!JSONObject(result).optBoolean("ok")) return result
        val entry = prefs.server(Prefs.normalizeUrl(url)) ?: return error("server not found")
        val handler = openServerHandler ?: return error("cannot open server")
        handler(entry)
        return JSONObject().put("ok", true).toString()
    }

    @JavascriptInterface
    fun deviceId(): String =
        if (caller() == Caller.OTHER) "" else prefs.deviceId()

    @JavascriptInterface
    fun notificationsEnabled(): String {
        val who = caller()
        if (who != Caller.APP && who != Caller.ACTIVE_SERVER) return denied()
        val active = prefs.activeServer()
        return JSONObject()
            .put("enabled", active?.notificationsEnabled ?: false)
            .put("serverUrl", active?.url ?: JSONObject.NULL)
            .toString()
    }

    @JavascriptInterface
    fun setNotificationsEnabled(enabled: String): String {
        val who = caller()
        if (who != Caller.APP && who != Caller.ACTIVE_SERVER) return denied()
        val active = prefs.activeServer()
            ?: return error("no active server")
        val value = enabled.equals("true", ignoreCase = true) ||
            enabled == "1"
        val updated = prefs.saveServer(active.url, null, value)
        listener?.onNotificationsToggled(updated, value)
        return JSONObject()
            .put("ok", true)
            .put("server", serverJson(updated, true))
            .toString()
    }

    // ---- helpers -------------------------------------------------------------

    private fun serverJson(entry: ServerEntry, active: Boolean): JSONObject = JSONObject()
        .put("name", entry.name)
        .put("url", entry.url)
        .put("hasToken", entry.token != null)
        .put("notificationsEnabled", entry.notificationsEnabled)
        .put("active", active)

    private fun denied(): String = error("not allowed")

    private fun error(message: String): String =
        JSONObject().put("ok", false).put("error", message).toString()

    companion object {
        /**
         * Lower-cased `scheme://host[:port]`, dropping a default port, or null
         * for a URL without an http(s) scheme and host.
         */
        fun originOf(url: String?): String? {
            if (url.isNullOrBlank()) return null
            val uri = try {
                Uri.parse(url.trim())
            } catch (e: Exception) {
                return null
            }
            val scheme = uri.scheme?.lowercase() ?: return null
            if (scheme != "http" && scheme != "https") return null
            val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
            val port = uri.port
            val defaultPort = if (scheme == "https") 443 else 80
            val portPart = if (port == -1 || port == defaultPort) "" else ":$port"
            return "$scheme://$host$portPart"
        }
    }
}
