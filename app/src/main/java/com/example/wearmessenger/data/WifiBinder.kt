package com.example.wearmessenger.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/**
 * Wear OS sends app traffic through the phone over Bluetooth by default, even when Wi-Fi is on,
 * and a server on the local network is often unreachable that way. While the app is visible this
 * asks for Wi-Fi and routes all of the app's connections over it. Without Wi-Fi in range, traffic
 * stays on the default (Bluetooth) route.
 */
class WifiBinder(context: Context) : DefaultLifecycleObserver {

    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private var registered = false

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            connectivity.bindProcessToNetwork(network)
        }

        override fun onLost(network: Network) {
            if (connectivity.boundNetworkForProcess == network) connectivity.bindProcessToNetwork(null)
        }
    }

    override fun onStart(owner: LifecycleOwner) {
        if (registered) return
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        connectivity.requestNetwork(request, callback)
        registered = true
    }

    // Releasing the request lets the watch turn Wi-Fi off again, which saves battery.
    override fun onStop(owner: LifecycleOwner) {
        if (!registered) return
        connectivity.unregisterNetworkCallback(callback)
        connectivity.bindProcessToNetwork(null)
        registered = false
    }
}
