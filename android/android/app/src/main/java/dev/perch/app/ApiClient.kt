package dev.perch.app

import org.json.JSONObject
import java.io.IOException
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Minimal HTTP client for the server's native-push endpoints
 * (`/api/push/fcm/...`, added in Phase 1). Uses [HttpURLConnection] — three
 * endpoints don't justify an OkHttp dependency.
 *
 * All methods are blocking; call them off the main thread (the FCM service /
 * bridge background thread is fine). Failures never throw — inspect
 * [Result.code] (`-1` for transport errors) and [Result.ok].
 *
 * When [authToken] is non-blank it is sent as the `x-auth-token` header, which
 * the server's auth gate already accepts alongside cookie sessions.
 */
class ApiClient {

    data class Result(val code: Int, val body: String) {
        val ok: Boolean get() = code in 200..299
    }

    /** POST /api/push/fcm/register — body `{token, serverUrl, deviceId}`. */
    fun registerFcmToken(
        serverUrl: String,
        authToken: String?,
        fcmToken: String,
        deviceId: String,
    ): Result {
        val normalized = Prefs.normalizeUrl(serverUrl)
        return post(
            endpoint(normalized, "register"),
            authToken,
            JSONObject()
                .put("token", fcmToken)
                .put("serverUrl", normalized)
                .put("deviceId", deviceId)
                .toString(),
        )
    }

    /**
     * POST /api/push/fcm/unregister — body `{token}`.
     * [timeoutMs] > 0 overrides both connect and read timeouts — used for the
     * spec-R6 "unregister exactly once, short timeout, no retry" path.
     */
    fun unregisterFcmToken(
        serverUrl: String,
        authToken: String?,
        fcmToken: String,
        timeoutMs: Int = 0,
    ): Result = post(
        endpoint(serverUrl, "unregister"),
        authToken,
        JSONObject().put("token", fcmToken).toString(),
        timeoutMs,
    )

    /** GET /api/push/fcm/status?deviceId=… — returns `{registered: boolean}`. */
    fun fcmStatus(
        serverUrl: String,
        authToken: String?,
        deviceId: String,
    ): Result = get(
        endpoint(serverUrl, "status") +
            "?deviceId=" + URLEncoder.encode(deviceId, Charsets.UTF_8.name()),
        authToken,
    )

    private fun endpoint(serverUrl: String, path: String): String =
        Prefs.normalizeUrl(serverUrl) + "/api/push/fcm/" + path

    private fun post(url: String, authToken: String?, body: String, timeoutMs: Int = 0): Result {
        val conn = open(url, "POST", authToken, timeoutMs) ?: return transportError()
        return try {
            conn.setRequestProperty("Content-Type", "application/json")
            conn.doOutput = true
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
            read(conn)
        } catch (e: IOException) {
            transportError(e)
        } finally {
            conn.disconnect()
        }
    }

    private fun get(url: String, authToken: String?): Result {
        val conn = open(url, "GET", authToken, 0) ?: return transportError()
        return try {
            read(conn)
        } catch (e: IOException) {
            transportError(e)
        } finally {
            conn.disconnect()
        }
    }

    private fun open(url: String, method: String, authToken: String?, timeoutMs: Int): HttpURLConnection? {
        val connectTimeoutValue = if (timeoutMs > 0) timeoutMs else CONNECT_TIMEOUT_MS
        val readTimeoutValue = if (timeoutMs > 0) timeoutMs else READ_TIMEOUT_MS
        return try {
            (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = connectTimeoutValue
                readTimeout = readTimeoutValue
                requestMethod = method
                instanceFollowRedirects = true
                setRequestProperty("Accept", "application/json")
                if (!authToken.isNullOrBlank()) {
                    setRequestProperty("x-auth-token", authToken)
                }
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun read(conn: HttpURLConnection): Result {
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val body = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
        return Result(code, body.take(MAX_BODY_CHARS))
    }

    private fun transportError(e: Exception? = null): Result =
        Result(code = -1, body = e?.message ?: "network error")

    companion object {
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 15_000
        private const val MAX_BODY_CHARS = 64 * 1024
    }
}
