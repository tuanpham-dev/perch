package dev.perch.app

import android.content.Context
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Wiring helpers for the `perchNative` JS bridge.
 *
 * `addJavascriptInterface` bindings persist for the lifetime of the WebView
 * across same-WebView navigations, so a single [install] call covers every page
 * the WebView loads — including remote `http(s)` server origins, which is what
 * lets the client's Settings → Behavior toggle (T3.x) reach the bridge.
 * [Client.onPageFinished] re-adds the interface defensively in case a future
 * WebView recreation path drops it.
 *
 * T2.4 owns the full navigation flow; it should set a [Client] subclass (or
 * compose its own WebViewClient and call [install] from `onPageFinished`).
 */
object Perch {

    const val BRIDGE_NAME = "perchNative"

    fun createBridge(context: Context): PerchBridge = PerchBridge(context)

    /** Attach [bridge] as `window.perchNative`. Safe to call repeatedly. */
    fun install(webView: WebView, bridge: PerchBridge) {
        webView.addJavascriptInterface(bridge, BRIDGE_NAME)
    }

    /**
     * Minimal WebViewClient that keeps the bridge attached on every page load.
     * Subclass and override [onPageFinished] / error handling for T2.4's
     * navigation flow — call `super` to keep the re-injection.
     */
    open class Client(private val bridge: PerchBridge) : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String?) {
            super.onPageFinished(view, url)
            install(view, bridge)
        }
    }
}
