package com.example.wearmessenger

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.wearmessenger.data.Api
import com.example.wearmessenger.data.ApiException
import com.example.wearmessenger.data.DialogSummary
import com.example.wearmessenger.data.Message
import com.example.wearmessenger.data.ServerPool
import com.example.wearmessenger.data.Session
import com.example.wearmessenger.data.SessionStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.UUID

data class LoginState(val loading: Boolean = false, val error: String? = null)

data class DialogsState(
    val items: List<DialogSummary> = emptyList(),
    val loaded: Boolean = false,
    val error: String? = null,
)

data class ChatState(
    val dialogId: String = "",
    val messages: List<Message> = emptyList(),
    val cursor: String? = null,
    val loaded: Boolean = false,
    val sending: Boolean = false,
    val error: String? = null,
    /** Last message that no server accepted; kept so the user can retry instead of re-dictating. */
    val unsent: UnsentMessage? = null,
)

data class UnsentMessage(val id: String, val text: String)

data class UsersState(
    val query: String = "",
    val items: List<String> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null,
)

class MessengerViewModel(app: Application) : AndroidViewModel(app) {

    private val store = SessionStore(app)
    private val pool = ServerPool(store.serverUrls, store.activeServer)

    private val _session = MutableStateFlow(store.load())
    val session: StateFlow<Session?> = _session.asStateFlow()

    val serverUrls: List<String> get() = pool.urls
    val activeServer: StateFlow<Int> = pool.active
    val lastUsername: String get() = store.lastUsername

    init {
        viewModelScope.launch { pool.active.collect { store.activeServer = it } }
    }

    private val _login = MutableStateFlow(LoginState())
    val login: StateFlow<LoginState> = _login.asStateFlow()

    private val _dialogs = MutableStateFlow(DialogsState())
    val dialogs: StateFlow<DialogsState> = _dialogs.asStateFlow()

    private val _chat = MutableStateFlow(ChatState())
    val chat: StateFlow<ChatState> = _chat.asStateFlow()

    private val _users = MutableStateFlow(UsersState())
    val users: StateFlow<UsersState> = _users.asStateFlow()

    private fun api() = Api(pool, _session.value?.token)

    // ---------- auth ----------

    /** Signs in; the server creates the account if the name is free. */
    fun signIn(username: String, password: String, servers: List<String>) {
        if (_login.value.loading) return
        val name = username.trim()
        if (name.isEmpty() || password.isEmpty()) {
            _login.value = LoginState(error = "Enter name and password")
            return
        }
        if (servers.none { it.isNotBlank() }) {
            _login.value = LoginState(error = "Enter a server address")
            return
        }
        store.serverUrls = servers
        pool.setUrls(servers)
        _login.value = LoginState(loading = true)
        viewModelScope.launch {
            try {
                val res = Api(pool, null).auth(name, password)
                store.lastUsername = res.username
                val s = Session(res.token, res.username)
                store.save(s)
                _dialogs.value = DialogsState()
                _chat.value = ChatState()
                _session.value = s
                _login.value = LoginState()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _login.value = LoginState(error = e.userMessage())
            }
        }
    }

    fun logout() {
        val api = api()
        viewModelScope.launch { runCatching { api.logout() } }
        clearSession()
    }

    private fun clearSession() {
        store.save(null)
        _session.value = null
        _dialogs.value = DialogsState()
        _chat.value = ChatState()
        _users.value = UsersState()
    }

    // ---------- dialogs ----------

    suspend fun refreshDialogs() {
        try {
            val items = api().dialogs()
            _dialogs.value = DialogsState(items = items, loaded = true)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleAuthError(e)
            _dialogs.update { it.copy(loaded = true, error = e.userMessage()) }
        }
    }

    // ---------- chat ----------

    fun openChat(dialogId: String) {
        if (_chat.value.dialogId != dialogId) _chat.value = ChatState(dialogId = dialogId)
    }

    /** Fetches messages newer than the ones already shown. */
    suspend fun pollChat() {
        val id = _chat.value.dialogId.ifEmpty { return }
        try {
            val page = api().messages(id, _chat.value.cursor)
            _chat.update {
                if (it.dialogId == id) it.merge(page.messages).copy(cursor = page.cursor, loaded = true, error = null)
                else it
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleAuthError(e)
            _chat.update { if (it.dialogId == id) it.copy(loaded = true, error = e.userMessage()) else it }
        }
    }

    fun send(text: String) {
        send(UnsentMessage(UUID.randomUUID().toString().replace("-", ""), text.trim()))
    }

    /** Same id as the failed attempt, so the server stores it once even if that attempt did arrive. */
    fun retrySend() {
        _chat.value.unsent?.let { send(it) }
    }

    private fun send(message: UnsentMessage) {
        val id = _chat.value.dialogId.ifEmpty { return }
        if (message.text.isEmpty()) return
        _chat.update { it.copy(sending = true, error = null) }
        viewModelScope.launch {
            try {
                val msg = api().send(id, message.id, message.text)
                _chat.update {
                    if (it.dialogId == id) it.merge(listOf(msg)).copy(sending = false, unsent = null) else it
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                handleAuthError(e)
                _chat.update {
                    if (it.dialogId == id) it.copy(sending = false, error = e.userMessage(), unsent = message) else it
                }
            }
        }
    }

    // Fresh copies win: servers may later agree on an earlier timestamp for a message we already show.
    private fun ChatState.merge(fresh: List<Message>): ChatState =
        if (fresh.isEmpty()) this
        else copy(messages = (fresh + messages).distinctBy { it.id }.sortedWith(compareBy({ it.ts }, { it.id })))

    // ---------- new chat ----------

    fun searchUsers(query: String) {
        _users.value = UsersState(query = query, items = _users.value.items, loading = true)
        viewModelScope.launch {
            try {
                val items = api().users(query)
                _users.update { if (it.query == query) UsersState(query, items) else it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                handleAuthError(e)
                _users.update { if (it.query == query) it.copy(loading = false, error = e.userMessage()) else it }
            }
        }
    }

    fun startChat(peer: String, onOpened: (DialogSummary) -> Unit) {
        viewModelScope.launch {
            try {
                onOpened(api().openDialog(peer))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                handleAuthError(e)
                _users.update { it.copy(error = e.userMessage()) }
            }
        }
    }

    // ---------- helpers ----------

    private fun handleAuthError(e: Exception) {
        if (e is ApiException && e.code == 401 && _session.value != null) {
            clearSession()
            _login.value = LoginState(error = "Session expired, sign in again")
        }
    }

    private fun Throwable.userMessage(): String = when (this) {
        is ApiException -> message ?: "Error"
        is SocketTimeoutException -> "Server timeout"
        is IOException -> "No connection to server"
        else -> message ?: "Error"
    }
}
