package com.example.wearmessenger.ui

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.CompactChip
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.Text
import com.example.wearmessenger.MessengerViewModel
import com.example.wearmessenger.data.DialogSummary

@Composable
fun NewChatScreen(vm: MessengerViewModel, onOpened: (DialogSummary) -> Unit) {
    val state by vm.users.collectAsState()
    val listState = rememberScalingLazyListState()
    val search = rememberTextInput("Search name") { vm.searchUsers(it.trim()) }
    val idle = state.opening == null

    LaunchedEffect(Unit) { vm.searchUsers("") }

    ScreenList(listState, announcement = state.error?.let { "Error: $it" }) {
        item { ListHeader { Text("New chat") } }
        state.error?.let { error -> item { HintText(error, isError = true) } }
        item {
            Chip(
                onClick = search,
                enabled = idle,
                label = {
                    Text(
                        if (state.query.isEmpty()) "Search" else "“${state.query}”",
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                icon = { Icon(Icons.Default.Search, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (state.query.isNotEmpty()) {
            item {
                CompactChip(
                    onClick = { vm.searchUsers("") },
                    enabled = idle,
                    label = { Text("Clear") },
                    icon = { Icon(Icons.Default.Close, contentDescription = null) },
                    colors = ChipDefaults.secondaryChipColors(),
                )
            }
        }
        when {
            state.loading && state.items.isEmpty() -> item { Loading() }
            !state.loading && state.items.isEmpty() && state.error == null -> item { HintText("No users found") }
        }
        items(state.items, key = { it }) { name ->
            Chip(
                onClick = { vm.startChat(name, onOpened) },
                enabled = idle,
                label = {
                    Text(
                        if (state.opening == name) "Opening…" else name,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                icon = { if (state.opening == name) Loading() else Avatar(name) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
