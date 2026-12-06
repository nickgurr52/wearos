package com.example.wearmessenger.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.Add
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.CompactChip
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import com.example.wearmessenger.MessengerViewModel
import com.example.wearmessenger.data.DialogSummary

@Composable
fun DialogsScreen(
    vm: MessengerViewModel,
    me: String,
    onOpen: (DialogSummary) -> Unit,
    onNewChat: () -> Unit,
) {
    val state by vm.dialogs.collectAsState()
    val activeServer by vm.activeServer.collectAsState()
    var confirmLogout by rememberSaveable { mutableStateOf(false) }
    val listState = rememberScalingLazyListState()

    PollWhileVisible(Unit, 5_000) { vm.refreshDialogs() }

    // Chats come right after the header: reading is why people open the app.
    ScreenList(listState, announcement = state.error?.let { "Error: $it" }) {
        item { ListHeader { Text("Chats · $me", maxLines = 1, overflow = TextOverflow.Ellipsis) } }
        if (activeServer > 0) {
            item { HintText("Using backup server") }
        }
        state.error?.let { error -> item { HintText(error, isError = true) } }
        item {
            CompactChip(
                onClick = onNewChat,
                label = { Text("New chat") },
                icon = { Icon(Icons.Default.Add, contentDescription = null) },
                colors = ChipDefaults.primaryChipColors(),
            )
        }
        when {
            !state.loaded -> item { Loading() }
            state.items.isEmpty() && state.error == null -> item { HintText("No chats yet") }
        }
        items(state.items, key = { it.id }) { dialog ->
            DialogChip(dialog, me, onClick = { onOpen(dialog) })
        }
        item {
            CompactChip(
                onClick = { confirmLogout = true },
                label = { Text("Log out") },
                icon = { Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
            )
        }
    }

    ConfirmDialog(
        show = confirmLogout,
        title = "Log out?",
        confirmLabel = "Log out",
        onConfirm = {
            confirmLogout = false
            vm.logout()
        },
        onDismiss = { confirmLogout = false },
    )
}

@Composable
private fun DialogChip(dialog: DialogSummary, me: String, onClick: () -> Unit) {
    val last = dialog.last
    val preview = when {
        last == null -> "No messages yet"
        last.from.equals(me, ignoreCase = true) -> "You: ${last.text}"
        else -> last.text
    }
    Chip(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        colors = ChipDefaults.secondaryChipColors(),
        icon = { Avatar(dialog.peer) },
        label = {
            Text(
                dialog.peer,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontWeight = if (dialog.unread > 0) FontWeight.Bold else null,
                modifier = Modifier.weight(1f),
            )
            if (dialog.unread > 0) {
                Spacer(Modifier.width(4.dp))
                UnreadCount(dialog.unread)
            }
        },
        secondaryLabel = {
            Text(
                preview,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (last != null) {
                Spacer(Modifier.width(4.dp))
                Text(formatTime(last.ts), style = MaterialTheme.typography.caption3)
            }
        },
    )
}

@Composable
private fun UnreadCount(count: Int) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(UnreadBadge)
            .padding(horizontal = 6.dp)
            .clearAndSetSemantics { contentDescription = "$count unread" },
    ) {
        Text(
            if (count > 99) "99+" else count.toString(),
            style = MaterialTheme.typography.caption2,
            color = Color.White,
        )
    }
}
