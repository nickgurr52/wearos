package com.example.wearmessenger.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.itemsIndexed
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.ListHeader
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import com.example.wearmessenger.MessengerViewModel

private const val TIME_GAP_MS = 5 * 60 * 1000L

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
    val pending = if (current) state.pending else emptyList()
    val isMine = { from: String -> from.equals(me, ignoreCase = true) }

    // Items: header (0), messages + pending (1..n) or placeholder (1), reply button, status.
    val replyIndex = 1 + maxOf(messages.size + pending.size, 1)
    val newestKey = pending.lastOrNull()?.id ?: messages.lastOrNull()?.id
    var initialised by remember(dialogId) { mutableStateOf(false) }
    var lastReplyIndex by remember(dialogId) { mutableIntStateOf(0) }
    var incoming by remember(dialogId) { mutableStateOf<String?>(null) }

    LaunchedEffect(newestKey) {
        if (newestKey == null) return@LaunchedEffect
        val newest = messages.lastOrNull()
        val mineNewest = pending.isNotEmpty() || (newest != null && isMine(newest.from))
        if (!initialised) {
            listState.scrollToItem(replyIndex)
        } else {
            // Don't yank the user away from older messages they scrolled up to read.
            val nearBottom = listState.centerItemIndex >= lastReplyIndex - 2
            if (mineNewest || nearBottom) listState.animateScrollToItem(replyIndex)
            if (!mineNewest && newest != null) incoming = "$peer: ${newest.text}"
        }
        initialised = true
        lastReplyIndex = replyIndex
    }

    val announcement = if (current) state.error?.let { "Error: $it" } ?: incoming else null

    ScreenList(listState, announcement = announcement) {
        item { ListHeader { Text(peer, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
        if (messages.isEmpty() && pending.isEmpty()) {
            item { if (current && state.loaded) HintText("Say hi to $peer 👋") else Loading() }
        } else {
            itemsIndexed(messages, key = { _, m -> m.id }) { i, msg ->
                val mine = isMine(msg.from)
                val time = formatTime(msg.ts)
                // Times only where the conversation pauses, to save height on a small screen.
                val showTime = i == 0 || msg.ts - messages[i - 1].ts >= TIME_GAP_MS
                MessageBubble(
                    text = msg.text,
                    mine = mine,
                    meta = if (showTime) time else null,
                    spoken = "${if (mine) "You" else peer}: ${msg.text}, $time",
                )
            }
            items(pending, key = { it.id }) { p ->
                MessageBubble(
                    text = p.text,
                    mine = true,
                    meta = if (p.failed) "Not sent · tap to retry" else "Sending…",
                    spoken = "You: ${p.text}, ${if (p.failed) "not sent" else "sending"}",
                    dimmed = true,
                    onTap = if (p.failed) ({ vm.retry(p.id) }) else null,
                    tapLabel = "Retry",
                )
            }
        }
        item {
            Chip(
                onClick = reply,
                label = { Text("Reply") },
                icon = { Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null) },
                colors = ChipDefaults.primaryChipColors(),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        // In a chat the user is looking at the bottom, so errors go next to Reply.
        if (current && state.error != null) {
            item { HintText(state.error!!, isError = true) }
        }
    }
}

@Composable
private fun MessageBubble(
    text: String,
    mine: Boolean,
    meta: String?,
    spoken: String,
    dimmed: Boolean = false,
    onTap: (() -> Unit)? = null,
    tapLabel: String? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = if (mine) 20.dp else 0.dp, end = if (mine) 0.dp else 20.dp)
            // Sender is otherwise shown only by side and colour; say it explicitly.
            .clearAndSetSemantics {
                contentDescription = spoken
                if (onTap != null) onClick(label = tapLabel) { onTap(); true }
            },
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start,
    ) {
        Column(
            modifier = Modifier
                .alpha(if (dimmed) 0.6f else 1f)
                .clip(
                    RoundedCornerShape(
                        topStart = 14.dp,
                        topEnd = 14.dp,
                        bottomStart = if (mine) 14.dp else 4.dp,
                        bottomEnd = if (mine) 4.dp else 14.dp,
                    )
                )
                .background(if (mine) MyBubble else TheirBubble)
                .then(if (onTap != null) Modifier.clickable(onClick = onTap) else Modifier)
                .padding(horizontal = 10.dp, vertical = 6.dp),
        ) {
            Text(text, style = MaterialTheme.typography.body2, color = MaterialTheme.colors.onSurface)
            if (meta != null) {
                Text(
                    meta,
                    style = MaterialTheme.typography.caption3,
                    color = if (mine) MyBubbleMeta else MaterialTheme.colors.onSurfaceVariant,
                    modifier = Modifier.align(Alignment.End),
                )
            }
        }
    }
}
