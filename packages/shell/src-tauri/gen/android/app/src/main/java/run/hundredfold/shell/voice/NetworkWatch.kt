package run.hundredfold.shell.voice

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.util.Log

/**
 * Turns the platform's default-network callbacks into the two hints the voice session acts on: a network
 * is available (new or changed: check the connection, skip a reconnect wait) and the default network is
 * lost (the connection is as good as gone).
 *
 * A hand-over from Wi-Fi to mobile data reports the new network available and then the old one lost, in
 * either order; only the loss of the network that is still the default counts as lost, so the old
 * network's late `onLost` does not look like an outage.
 */
internal class DefaultNetworkTracker(
    networkPresent: Boolean = true,
    private val report: (available: Boolean) -> Unit,
) {
    private var current: Any? = null

    // With a network already there the first `onAvailable` only names it; with none, it is real news.
    private var seeded = !networkPresent

    @Synchronized
    fun available(network: Any) {
        current = network
        // The first callback after registering only says which network is already there: not news.
        if (!seeded) {
            seeded = true
            return
        }
        report(true)
    }

    @Synchronized
    fun lost(network: Any) {
        if (current != network) return
        current = null
        report(false)
    }
}

/**
 * Feeds the voice session network changes while voice mode runs: registered when the service's audio
 * comes up, unregistered when it goes down. The hints go to Rust (`VoiceNative.nativeNetworkChanged`),
 * which decides what a change means.
 */
class NetworkWatch(context: Context) {
    private val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java)
    private var callback: ConnectivityManager.NetworkCallback? = null

    @Synchronized
    fun start() {
        stop()
        val connectivity = manager ?: return
        val tracker = DefaultNetworkTracker(connectivity.activeNetwork != null) { available ->
            Log.i(TAG, "event=network_changed available=$available")
            VoiceNative.nativeNetworkChanged(available)
        }
        val registered = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = tracker.available(network)
            override fun onLost(network: Network) = tracker.lost(network)
        }
        try {
            connectivity.registerDefaultNetworkCallback(registered)
            callback = registered
            Log.i(TAG, "event=network_watch_started")
        } catch (error: RuntimeException) {
            // Diagnostics-grade: without hints the keepalive watchdog still finds a dead connection.
            Log.w(TAG, "event=network_watch_failed error=${error.javaClass.simpleName}")
        }
    }

    @Synchronized
    fun stop() {
        val registered = callback ?: return
        callback = null
        runCatching { manager?.unregisterNetworkCallback(registered) }
        Log.i(TAG, "event=network_watch_stopped")
    }

    private companion object {
        const val TAG = VoiceAudio.TAG
    }
}
