package dev.perch.app

import android.net.Uri
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient

/**
 * T2.4 navigation client for the app WebView.
 *
 * Extends Capacitor's [BridgeWebViewClient] (rather than a plain
 * [android.webkit.WebViewClient]) so all of Capacitor's own behavior is
 * preserved: `shouldInterceptRequest` still routes app-origin requests through
 * the local server while remote `http(s)` requests pass through, and
 * `shouldOverrideUrlLoading` still delegates to `Bridge.launchIntent`, which is
 * what honors `server.allowNavigation: ["*"]` (remote Perch origins load inside
 * the WebView; everything else is offered to the external browser).
 *
 * Adds three Perch-specific behaviors:
 *  - re-injects the `perchNative` bridge on every finished page load
 *    ([Perch.install] — same contract as [Perch.Client]);
 *  - reports MAIN-FRAME load failures to [MainActivity.onMainFrameError] so a
 *    native "can't reach server" view can replace the page. Subresource
 *    failures (`request.isForMainFrame == false`) are ignored — a missing
 *    image must not blank the UI;
 *  - intercepts `perch://connect` / `perch://servers` URLs and routes them to
 *    the bundled connect page. This is the native deep-link half of the
 *    "Switch server" affordance; the on-screen half is the floating
 *    "Switch server" button MainActivity overlays on remote pages.
 */
class PerchNavClient(
    bridge: Bridge,
    private val activity: MainActivity,
) : BridgeWebViewClient(bridge) {

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        if (uri != null && PERCH_SCHEME.equals(uri.scheme, ignoreCase = true)) {
            activity.onPerchScheme(uri)
            return true
        }
        return super.shouldOverrideUrlLoading(view, request)
    }

    /**
     * Legacy String-based callback. On API 26+ (our minSdk) WebView always
     * uses the [WebResourceRequest] variant above, so this only needs to catch
     * `perch://` links; everything else defers to the base implementation.
     */
    override fun shouldOverrideUrlLoading(view: WebView, url: String?): Boolean {
        val uri = url?.let { Uri.parse(it) }
        if (uri != null && PERCH_SCHEME.equals(uri.scheme, ignoreCase = true)) {
            activity.onPerchScheme(uri)
            return true
        }
        return super.shouldOverrideUrlLoading(view, url)
    }

    override fun onPageFinished(view: WebView, url: String?) {
        // BridgeWebViewClient fans out to WebViewListeners when progress == 100.
        super.onPageFinished(view, url)
        Perch.install(view, activity.perchBridge)
        activity.onPageFinished(url)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
            activity.onMainFrameError(request.url?.toString())
        }
    }

    companion object {
        private const val PERCH_SCHEME = "perch"
    }
}
