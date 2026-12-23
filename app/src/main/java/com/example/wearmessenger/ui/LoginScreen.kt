package com.example.wearmessenger.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.CompactChip
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.Text
import com.example.wearmessenger.MessengerViewModel

@Composable
fun LoginScreen(vm: MessengerViewModel) {
    val state by vm.login.collectAsState()
    var username by rememberSaveable { mutableStateOf(vm.lastUsername) }
    var password by rememberSaveable { mutableStateOf("") }
    var server1 by rememberSaveable { mutableStateOf(vm.serverUrls.getOrElse(0) { "" }) }
    var server2 by rememberSaveable { mutableStateOf(vm.serverUrls.getOrElse(1) { "" }) }
    var showServer by rememberSaveable { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val listState = rememberScalingLazyListState()
    // The name goes through the system input (voice or keyboard), the easiest way to type on a watch.
    val enterName = rememberTextInput("Your name") { username = it.trim() }

    val submit = {
        focus.clearFocus()
        vm.signIn(username, password, listOf(server1, server2))
    }

    ScreenList(listState, announcement = state.error?.let { "Error: $it" }) {
        item { ListHeader { Text("Messenger") } }
        item {
            Chip(
                onClick = enterName,
                label = { Text("Name") },
                secondaryLabel = {
                    Text(username.ifEmpty { "Tap to enter" }, maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                icon = { Icon(Icons.Default.Person, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        item {
            InputField(
                value = password,
                onValueChange = { password = it },
                label = "Password",
                isPassword = true,
                imeAction = ImeAction.Done,
                onImeAction = submit,
            )
        }
        item {
            Chip(
                onClick = submit,
                enabled = !state.loading,
                label = { Text(if (state.loading) "Signing in…" else "Sign in") },
                icon = { Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null) },
                colors = ChipDefaults.primaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        // Below the button, so it doesn't move away from the finger that is about to tap it again.
        state.error?.let { error -> item { HintText(error, isError = true) } }
        item {
            CompactChip(
                onClick = { showServer = !showServer },
                label = { Text("Servers") },
                icon = { Icon(Icons.Default.Settings, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.semantics { stateDescription = if (showServer) "Expanded" else "Collapsed" },
            )
        }
        if (showServer) {
            item { HintText("Server 1") }
            item {
                InputField(
                    value = server1,
                    onValueChange = { server1 = it },
                    label = "Server 1",
                    placeholder = "http://host:8080",
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done,
                    onImeAction = { focus.clearFocus() },
                )
            }
            item { HintText("Server 2 (backup)") }
            item {
                InputField(
                    value = server2,
                    onValueChange = { server2 = it },
                    label = "Server 2, backup",
                    placeholder = "optional",
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done,
                    onImeAction = { focus.clearFocus() },
                )
            }
        }
    }

    ConfirmDialog(
        show = state.confirmCreate != null,
        title = "No account “${state.confirmCreate}”. Create it?",
        confirmLabel = "Create account",
        onConfirm = { vm.signIn(username, password, listOf(server1, server2), create = true) },
        onDismiss = vm::cancelCreate,
    )
}
