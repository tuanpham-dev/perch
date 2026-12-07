# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Perch: the Firebase push backend is loaded by name (Push.loadBackend uses
# Class.forName("dev.perch.app.PushManagerImpl")), so R8 can't see it's used.
# Without these rules a minified release build drops or renames it and push
# silently stays disabled.
-keep class dev.perch.app.PushManagerImpl {
    <init>(android.content.Context);
}
-keep interface dev.perch.app.PushBackend { *; }

# window.perchNative: keep the bridge's @JavascriptInterface methods by name.
-keepclassmembers class dev.perch.app.PerchBridge {
    @android.webkit.JavascriptInterface <methods>;
}
