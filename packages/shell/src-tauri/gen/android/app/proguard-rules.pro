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

# Native voice: Rust (src/android.rs) looks these methods up by name over JNI, so
# nothing in Java or Kotlin refers to them and R8 would rename or remove them.
# android-keep.test.ts checks that every method Rust calls is covered here.
-keep class run.hundredfold.shell.voice.VoiceBridge {
    public <methods>;
}

# Only Rust calls this, by name (src/android_browser.rs). The same test checks it.
-keep class run.hundredfold.shell.BrowserHandOff {
    public <methods>;
}
