package com.example.wearmessenger.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import com.example.wearmessenger.MessengerViewModel
import com.example.wearmessenger.data.Message

@Composable
fun ChatScreen(vm: MessengerViewModel, me: String, dialogId: String, peer: String) {
    val state by vm.chat.collectAsState()
    val listState = rememberScalingLazyListState()
    val reply = rememberTextInput("Message to $peer") { vm.send(it) }

    PollWhileVisible(dialogId, 2_500) {
        vm.openChat(dialogId)
        vm.pollChat()
    }

    val current = state.dialogId == dialogId
    val messages = if (current) state.messages else emptyList()

    // Items: header (0), messages (1..n) or placeholder (1), reply button, status.
    val replyIndex = 1 + maxOf(messages.size, 1)
    var scrolledOnce by remember(dialogId) { mutableStateOf(false) }
    LaunchedEffect(messages.lastOrNull()?.id) {
        if (messages.isEmpty()) return@LaunchedEffect
        if (scrolledOnce) listState.animateScrollToItem(replyIndex) else listState.scrollToItem(replyIndex)
        scrolledOnce = true
    }

    ScreenList(listState) {
        item {
            ListHeader {
                Text(peer, maxLines = 1, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colors.primary)
            }
        }
        if (messages.isEmpty()) {
            item { if (current && state.loaded) HintText("Say hi to $peer 👋") else Loading() }
        } else {
            items(messages, key = { it.id }) { msg ->
                MessageBubble(msg, mine = msg.from.equals(me, ignoreCase = true))
            }
        }
        item {
            Chip(
                onClick = reply,
                enabled = !state.sending,
                label = { Text(if (state.sending) "Sending…" else "Reply") },
                icon = { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null) },
                colors = ChipDefaults.primaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (current && state.error != null) {
            item { HintText(state.error!!, isError = true) }
        }
        val unsent = state.unsent
        if (current && unsent != null && !state.sending) {
            item {
                Chip(
                    onClick = vm::retrySend,
                    label = { Text("Retry") },
                    secondaryLabel = { Text(unsent.text, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    icon = { Icon(Icons.Default.Refresh, contentDescription = null) },
                    colors = ChipDefaults.secondaryChipColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun MessageBubble(msg: Message, mine: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = if (mine) 20.dp else 0.dp, end = if (mine) 0.dp else 20.dp),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
    ) {
        Column(
            modifier = Modifier
                .clip(
                    RoundedCornerShape(
                        topStart = 14.dp,
                        topEnd = 14.dp,
                        bottomStart = if (mine) 14.dp else 4.dp,
                        bottomEnd = if (mine) 4.dp else 14.dp,
                    )
                )
                .background(if (mine) MyBubble else TheirBubble)
                .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Text(msg.text, style = MaterialTheme.typography.body2, color = MaterialTheme.colors.onSurface)
            Text(
                formatTime(msg.ts),
                style = MaterialTheme.typography.caption3,
                color = MaterialTheme.colors.onSurfaceVariant,
                modifier = Modifier.align(Alignment.End),
            )
        }
    }
}
