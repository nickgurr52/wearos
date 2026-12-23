package com.example.wearmessenger.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

private const val RELEASE_DELAY_MS = 60_000L

/**
 * Wear OS sends app traffic through the phone over Bluetooth by default, even when Wi-Fi is on,
 * and a server on the local network is often unreachable that way. While the app is visible this
 * asks for Wi-Fi and routes all of the app's connections over it. Without Wi-Fi in range, traffic
 * stays on the default (Bluetooth) route.
 *
 * One per process, like the network binding it controls: a recreated activity must not leave an old
 * timer behind that drops the new one's Wi-Fi.
 */
object WifiBinder : DefaultLifecycleObserver {

    private lateinit var connectivity: ConnectivityManager
    private var registered = false
    private val handler = Handler(Looper.getMainLooper())

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            connectivity.bindProcessToNetwork(network)
        }

        override fun onLost(network: Network) {
            if (connectivity.boundNetworkForProcess == network) connectivity.bindProcessToNetwork(null)
        }
    }

    /** Releasing the request lets the watch turn Wi-Fi off again, which saves battery. */
    private val release = Runnable {
        connectivity.unregisterNetworkCallback(callback)
        connectivity.bindProcessToNetwork(null)
        registered = false
    }

    override fun onStart(owner: LifecycleOwner) {
        handler.removeCallbacks(release)
        if (registered) return
        connectivity = (owner as Context).applicationContext.getSystemService(ConnectivityManager::class.java)
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        connectivity.requestNetwork(request, callback)
        registered = true
    }

    // Not at once: the system voice/keyboard screen also stops the app, and the dictated reply is
    // sent the moment it closes, before Wi-Fi could come back.
    override fun onStop(owner: LifecycleOwner) {
        handler.postDelayed(release, RELEASE_DELAY_MS)
    }
}
