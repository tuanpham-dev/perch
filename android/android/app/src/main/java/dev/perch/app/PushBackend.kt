package dev.perch.app

/**
 * Compile-time-free seam to the Firebase-backed push implementation.
 *
 * The real implementation (`PushManagerImpl`) lives in `src/push/java`, a
 * source set that app/build.gradle only adds when `google-services.json` is
 * present. [Push] loads it reflectively, so the rest of the app compiles and
 * runs — with push disabled — in push-less builds (spec R13).
 */
interface PushBackend {
    /**
     * Fetch the current FCM registration token. [callback] receives the token,
     * or null when unavailable (no Play services, Firebase init failure, ...).
     * Invoked on an arbitrary thread — callers must hop if needed.
     */
    fun fetchToken(callback: (String?) -> Unit)
}
