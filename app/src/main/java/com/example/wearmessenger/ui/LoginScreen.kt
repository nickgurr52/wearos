package com.example.wearmessenger.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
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

    val submit = {
        focus.clearFocus()
        vm.signIn(username, password, listOf(server1, server2))
    }

    ScreenList(listState) {
        item { ListHeader { Text("Messenger") } }
        item {
            InputField(
                value = username,
                onValueChange = { username = it },
                placeholder = "Name",
                onImeAction = { focus.moveFocus(FocusDirection.Down) },
            )
        }
        item {
            InputField(
                value = password,
                onValueChange = { password = it },
                placeholder = "Password",
                isPassword = true,
                imeAction = ImeAction.Done,
                onImeAction = submit,
            )
        }
        state.error?.let { error -> item { HintText(error, isError = true) } }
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
        item { HintText("A new name creates a new account") }
        item {
            CompactChip(
                onClick = { showServer = !showServer },
                label = { Text("Servers") },
                icon = { Icon(Icons.Default.Settings, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
            )
        }
        if (showServer) {
            item { HintText("Server 1") }
            item {
                InputField(
                    value = server1,
                    onValueChange = { server1 = it },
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
                    placeholder = "optional",
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Done,
                    onImeAction = { focus.clearFocus() },
                )
            }
        }
    }
}
