package dev.perch.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.coordinatorlayout.widget.CoordinatorLayout
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity

/**
 * Single-activity host for the Perch Android shell (T2.4).
 *
 * Navigation model:
 *  - Cold start: if [Prefs.activeServer] exists the WebView loads that server
 *    (with `?token=` appended when a token is stored — safe because the server
 *    prefers a valid auth cookie over the query param, see tokenFromRequest in
 *    server/src/security.ts); otherwise the bundled connect page that the
 *    bridge already loaded at `appUrl` simply stays.
 *  - The connect page's Connect flow (saveServer + setActiveServer +
 *    `location.href = serverUrl`) navigates the same WebView to the remote
 *    server — allowed by `server.allowNavigation: ["*"]`.
 *  - "Switch server" affordances reaching the connect page again: a floating
 *    "Switch server" button overlaid on non-connect pages, the hardware back
 *    chain below, and the `perch://connect` / `perch://servers` URL scheme
 *    intercepted by [PerchNavClient].
 *  - Hardware back: WebView history → connect page → exit.
 *  - MAIN-FRAME load failures show a native error view with a "Back to
 *    servers" button; subresource failures are ignored.
 *
 * `perchBridge.listener` (T2.5) drives FCM registration: every bridge-side
 * change converges on [Push.syncRegistration], which unregisters a stale
 * `(serverUrl, token)` pair exactly once (spec R6) and registers the token
 * with the active server only when its notifications are enabled (R5/R11).
 * Notification taps route through [routeFromNotification] (spec R9).
 */
class MainActivity : BridgeActivity() {

    /** T2.5 attaches its FCM listener here. */
    lateinit var perchBridge: PerchBridge
        private set

    private lateinit var prefs: Prefs

    private var errorView: View? = null
    private var failedUrlView: TextView? = null
    private var switchButton: View? = null

    /**
     * Server URL carried by a notification tap that arrived before [prefs]
     * existed (BridgeActivity forwards the launch intent to onNewIntent during
     * super.onCreate). Consumed at the end of onCreate.
     */
    private var pendingNotificationServer: String? = null

    /** scheme://host[:port] of the bundled app origin (e.g. https://localhost). */
    private val appOrigin: String by lazy {
        Uri.parse(bridge.appUrl).let { u ->
            val port = if (u.port != -1) ":${u.port}" else ""
            "${u.scheme}://${u.host}$port"
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        prefs = Prefs(this)
        perchBridge = Perch.createBridge(this)

        // T2.5: FCM registration side-effects. Listener callbacks fire on the
        // JavaBridge thread; Push marshals everything onto its own executor.
        // All three events converge on syncRegistration(): it unregisters the
        // recorded (serverUrl, token) pair exactly once when it no longer
        // matches the active+enabled server (spec R6), then registers the
        // current pair (spec R5/R11).
        perchBridge.listener = object : PerchBridge.Listener {
            override fun onNotificationsToggled(server: ServerEntry, enabled: Boolean) {
                Push.syncRegistration()
            }

            override fun onActiveServerChanged(previousUrl: String?, newUrl: String?) {
                Push.syncRegistration()
            }

            override fun onServerRemoved(url: String) {
                Push.syncRegistration()
            }
        }
        Push.init(this)
        requestNotificationPermission()

        val webView = bridge.webView
        if (webView == null) {
            // Capacitor's layout failed to inflate (see BridgeActivity.load) —
            // nothing to host.
            finish()
            return
        }

        // T2.2: make window.perchNative reachable from every page the WebView
        // loads; PerchNavClient re-installs it defensively on each page finish.
        Perch.install(webView, perchBridge)
        // setWebViewClient (not webView.webViewClient =) keeps Bridge's own
        // webViewClient field in sync for anything that reads it later.
        bridge.setWebViewClient(PerchNavClient(bridge, this))

        addOverlays()
        installBackHandler()

        // Cold-start routing. With no active server the bridge's initial
        // loadUrl(appUrl) already shows the connect page — do nothing.
        // A notification tap that launched the app takes precedence: route
        // it instead of the default active-server load.
        val active = prefs.activeServer()
        if (active != null && pendingNotificationServer == null) {
            webView.loadUrl(serverEntryUrl(active))
        }
        pendingNotificationServer?.let {
            pendingNotificationServer = null
            routeFromNotification(it)
        }
    }

    /**
     * Warm notification tap: launchMode is singleTask, so taps on a live
     * activity arrive here. During the initial super.onCreate() Capacitor
     * BridgeActivity also forwards the launch intent through this method —
     * before [prefs] exists — so stash the extra and let onCreate consume it.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Only notification-tap intents carry routing state — ignore anything
        // else Capacitor forwards (deep links, plugin intents).
        if (intent.action != NotificationHelper.ACTION_NOTIFICATION_TAP) return
        if (::prefs.isInitialized) {
            routeFromNotification(intent.getStringExtra(NotificationHelper.EXTRA_SERVER))
        } else {
            pendingNotificationServer = intent.getStringExtra(NotificationHelper.EXTRA_SERVER)
        }
    }

    // ---- Callbacks invoked by PerchNavClient ---------------------------------

    /** A page finished loading: clear any error overlay, sync overlay chrome. */
    fun onPageFinished(url: String?) {
        errorView?.visibility = View.GONE
        switchButton?.visibility =
            if (isConnectPage(url)) View.GONE else View.VISIBLE
    }

    /**
     * A main-frame navigation failed (DNS, refused connection, TLS, captive
     * portal, ...). Subresource errors never reach here — see PerchNavClient.
     */
    fun onMainFrameError(url: String?) {
        // Never cover the bundled connect page itself — a failure there would
        // make "Back to servers" a loop.
        if (isConnectPage(url)) return
        failedUrlView?.text = url ?: getString(android.R.string.unknownName)
        errorView?.visibility = View.VISIBLE
    }

    /** `perch://connect` / `perch://servers` (and path-style variants). */
    fun onPerchScheme(uri: Uri) {
        val target = uri.host?.takeIf { it.isNotEmpty() }
            ?: uri.path?.trim('/')
        if (target.equals("connect", true) || target.equals("servers", true)) {
            loadConnectPage()
        }
    }

    // ---- Navigation helpers ----------------------------------------------------

    /** Load the bundled connect page (the Capacitor app origin). */
    fun loadConnectPage() {
        val webView = bridge.webView ?: return
        errorView?.visibility = View.GONE
        webView.loadUrl(bridge.appUrl)
    }

    /** True when [url] points at the bundled app origin (the connect page). */
    private fun isConnectPage(url: String?): Boolean {
        if (url == null) return false
        return url == appOrigin ||
            url.startsWith("$appOrigin/") ||
            url.startsWith("$appOrigin?")
    }

    /**
     * Entry URL for a saved server on cold start / re-activation: the server
     * URL plus `?token=` when a token is stored. Appending a stale token is
     * harmless — the server's tokenFromRequest prefers a valid auth cookie,
     * and a valid token re-mints the 30-day cookie when the cookie is gone.
     */
    private fun serverEntryUrl(entry: ServerEntry): String {
        val token = entry.token ?: return entry.url
        val sep = if (entry.url.contains("?")) "&" else "?"
        return "${entry.url}$sep" + "token=" + Uri.encode(token)
    }

    /**
     * Spec R9 tap routing for a notification's payload `server` field:
     *  1. server is in the saved list → make it active (Push.syncRegistration
     *     re-registers the FCM token when the server changed) and load it;
     *  2. otherwise, if an active server exists → load it;
     *  3. no active server at all → connect page.
     */
    private fun routeFromNotification(server: String?) {
        val webView = bridge.webView ?: return
        errorView?.visibility = View.GONE

        val target = server
            ?.let { Prefs.normalizeUrl(it) }
            ?.takeIf { it.isNotEmpty() && prefs.server(it) != null }
        when {
            target != null -> {
                if (prefs.activeUrl() != target) {
                    prefs.setActiveUrl(target)
                    Push.syncRegistration()
                }
                prefs.server(target)?.let { webView.loadUrl(serverEntryUrl(it)) }
            }
            prefs.activeServer() != null -> {
                prefs.activeServer()?.let { webView.loadUrl(serverEntryUrl(it)) }
            }
            else -> loadConnectPage()
        }
    }

    /** Android 13+ runtime permission for posting FCM notifications (spec R9). */
    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQUEST_POST_NOTIFICATIONS,
            )
        }
    }

    // ---- Overlays ---------------------------------------------------------------

    /**
     * The activity content root is Capacitor's CoordinatorLayout containing
     * the WebView; overlays are added as siblings so they draw above it.
     */
    private fun addOverlays() {
        val webView = bridge.webView ?: return
        val root = webView.parent as? ViewGroup
            ?: findViewById<ViewGroup>(android.R.id.content)

        val message = TextView(this).apply {
            text = "Can't reach server"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            gravity = Gravity.CENTER
        }
        val urlView = TextView(this).apply {
            setTextColor(Color.parseColor("#B0B0B0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
        }
        failedUrlView = urlView
        val backButton = Button(this).apply {
            text = "Back to servers"
            setOnClickListener { loadConnectPage() }
        }

        val error = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            // Matches the connect page's theme-color (#21252b).
            setBackgroundColor(Color.parseColor("#21252b"))
            val pad = dp(32)
            setPadding(pad, pad, pad, pad)
            addView(message)
            addView(urlView)
            addView(backButton)
            visibility = View.GONE
        }
        errorView = error
        root.addView(
            error,
            overlayParams(
                root,
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER,
            )
        )

        val switch = Button(this).apply {
            text = "Switch server"
            visibility = View.GONE
            setOnClickListener { loadConnectPage() }
        }
        switchButton = switch
        root.addView(
            switch,
            overlayParams(
                root,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.END,
                marginHorizontal = dp(16),
                marginBottom = dp(64), // clear the gesture/nav bar under edge-to-edge
            )
        )
    }

    /**
     * Layout params for an overlay sibling of the WebView. Uses
     * CoordinatorLayout.LayoutParams (which honors `layout_gravity`) when the
     * parent is Capacitor's CoordinatorLayout, falling back to FrameLayout
     * params for the android.R.id.content fallback.
     */
    private fun overlayParams(
        root: ViewGroup,
        width: Int,
        height: Int,
        gravity: Int,
        marginHorizontal: Int = 0,
        marginBottom: Int = 0,
    ): ViewGroup.LayoutParams {
        return if (root is CoordinatorLayout) {
            CoordinatorLayout.LayoutParams(width, height).apply {
                this.gravity = gravity
                leftMargin = marginHorizontal
                rightMargin = marginHorizontal
                bottomMargin = marginBottom
            }
        } else {
            FrameLayout.LayoutParams(width, height, gravity).apply {
                setMargins(marginHorizontal, 0, marginHorizontal, marginBottom)
            }
        }
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()

    private companion object {
        const val REQUEST_POST_NOTIFICATIONS = 1001
    }

    // ---- Hardware back ------------------------------------------------------------

    /**
     * Back chain: WebView history → connect page → exit. Registered once; the
     * callback stays enabled for the activity's lifetime and re-dispatches to
     * the system (finish) when there's nowhere left to go.
     */
    private fun installBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge.webView
                when {
                    webView != null && webView.canGoBack() -> webView.goBack()
                    webView != null && !isConnectPage(webView.url) -> loadConnectPage()
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })
    }
}
