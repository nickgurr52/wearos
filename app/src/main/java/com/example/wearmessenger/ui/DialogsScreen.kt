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
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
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
    val listState = rememberScalingLazyListState()

    PollWhileVisible(Unit, 5_000) { vm.refreshDialogs() }

    ScreenList(listState) {
        item { ListHeader { Text("Chats · $me", maxLines = 1, overflow = TextOverflow.Ellipsis) } }
        if (vm.serverUrls.size > 1) {
            item { HintText("via server ${activeServer + 1}") }
        }
        item {
            Chip(
                onClick = onNewChat,
                label = { Text("New chat") },
                icon = { Icon(Icons.Default.Add, contentDescription = null) },
                colors = ChipDefaults.primaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        when {
            !state.loaded -> item { Loading() }
            state.items.isEmpty() && state.error == null -> item { HintText("No chats yet") }
        }
        items(state.items, key = { it.id }) { dialog ->
            DialogChip(dialog, me, onClick = { onOpen(dialog) })
        }
        state.error?.let { error -> item { HintText(error, isError = true) } }
        item {
            CompactChip(
                onClick = vm::logout,
                label = { Text("Log out") },
                icon = { Icon(Icons.AutoMirrored.Filled.ExitToApp, contentDescription = null) },
                colors = ChipDefaults.secondaryChipColors(),
            )
        }
    }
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
            .padding(horizontal = 6.dp),
    ) {
        Text(
            if (count > 99) "99+" else count.toString(),
            style = MaterialTheme.typography.caption2,
            color = Color.White,
        )
    }
}
