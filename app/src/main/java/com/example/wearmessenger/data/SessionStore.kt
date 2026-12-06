package com.example.wearmessenger.data

import android.content.Context
import androidx.core.content.edit
import com.example.wearmessenger.BuildConfig

data class Session(val token: String, val username: String)

/** Persists server list and the signed-in session across app restarts. */
class SessionStore(context: Context) {

    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)

    var serverUrls: List<String>
        get() = (prefs.getString("serverUrls", null) ?: BuildConfig.DEFAULT_SERVER_URLS)
            .split(',', '\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        set(value) = prefs.edit { putString("serverUrls", value.joinToString("\n") { it.trim() }) }

    /** Index of the server that answered last, tried first next time. */
    var activeServer: Int
        get() = prefs.getInt("activeServer", 0)
        set(value) = prefs.edit { putInt("activeServer", value) }

    var lastUsername: String
        get() = prefs.getString("lastUsername", "") ?: ""
        set(value) = prefs.edit { putString("lastUsername", value) }

    fun load(): Session? {
        val token = prefs.getString("token", null) ?: return null
        val username = prefs.getString("username", null) ?: return null
        return Session(token, username)
    }

    fun save(session: Session?) = prefs.edit {
        if (session == null) {
            remove("token")
            remove("username")
        } else {
            putString("token", session.token)
            putString("username", session.username)
        }
    }
}
