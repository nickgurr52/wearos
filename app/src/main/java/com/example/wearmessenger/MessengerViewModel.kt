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

data class LoginState(
    val loading: Boolean = false,
    val error: String? = null,
    /** Name the server doesn't know; the user is asked before an account is created for it. */
    val confirmCreate: String? = null,
)

data class DialogsState(
    val items: List<DialogSummary> = emptyList(),
    val loaded: Boolean = false,
    val error: String? = null,
)

data class ChatState(
    val dialogId: String = "",
    val messages: List<Message> = emptyList(),
    /** Sent by this watch but not yet confirmed by a server; shown dimmed after [messages]. */
    val pending: List<PendingMessage> = emptyList(),
    val cursor: String? = null,
    val loaded: Boolean = false,
    val error: String? = null,
)

/** [failed]: no server accepted it; kept so the user can retry instead of re-dictating. */
data class PendingMessage(val id: String, val text: String, val failed: Boolean = false)

data class UsersState(
    val query: String = "",
    val items: List<String> = emptyList(),
    val loading: Boolean = false,
    val error: String? = null,
    /** User whose chat is being opened; other taps are ignored meanwhile. */
    val opening: String? = null,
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

    /** Signs in. An unknown name asks for confirmation first; [create] = true then registers it. */
    fun signIn(username: String, password: String, servers: List<String>, create: Boolean = false) {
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
                val res = Api(pool, null).auth(name, password, create)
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
                _login.value =
                    if (e is ApiException && e.code == 404 && !create) LoginState(confirmCreate = name)
                    else LoginState(error = e.userMessage())
            }
        }
    }

    fun cancelCreate() {
        _login.update { it.copy(confirmCreate = null) }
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

    /** Shows the message immediately (dimmed) and delivers it in the background. */
    fun send(text: String) {
        val clean = text.trim().ifEmpty { return }
        val message = PendingMessage(UUID.randomUUID().toString().replace("-", ""), clean)
        _chat.update { it.copy(pending = it.pending + message) }
        deliver(message)
    }

    /** Same id as the failed attempt, so the server stores it once even if that attempt did arrive. */
    fun retry(messageId: String) {
        val message = _chat.value.pending.find { it.id == messageId && it.failed } ?: return
        _chat.update { s -> s.copy(pending = s.pending.map { if (it.id == messageId) it.copy(failed = false) else it }) }
        deliver(message)
    }

    private fun deliver(message: PendingMessage) {
        val id = _chat.value.dialogId.ifEmpty { return }
        viewModelScope.launch {
            try {
                val msg = api().send(id, message.id, message.text)
                _chat.update { if (it.dialogId == id) it.merge(listOf(msg)) else it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                handleAuthError(e)
                _chat.update { s ->
                    if (s.dialogId != id) s
                    else s.copy(
                        error = "Not sent: ${e.userMessage()}",
                        pending = s.pending.map { if (it.id == message.id) it.copy(failed = true) else it },
                    )
                }
            }
        }
    }

    // Fresh copies win: servers may later agree on an earlier timestamp for a message we already show.
    // A confirmed message (from send or from a poll) replaces its pending copy.
    private fun ChatState.merge(fresh: List<Message>): ChatState {
        if (fresh.isEmpty()) return this
        val freshIds = fresh.mapTo(HashSet()) { it.id }
        return copy(
            messages = (fresh + messages).distinctBy { it.id }.sortedWith(compareBy({ it.ts }, { it.id })),
            pending = pending.filterNot { it.id in freshIds },
        )
    }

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
        if (_users.value.opening != null) return
        _users.update { it.copy(opening = peer, error = null) }
        viewModelScope.launch {
            try {
                val dialog = api().openDialog(peer)
                _users.update { it.copy(opening = null) }
                onOpened(dialog)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                handleAuthError(e)
                _users.update { it.copy(opening = null, error = e.userMessage()) }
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
