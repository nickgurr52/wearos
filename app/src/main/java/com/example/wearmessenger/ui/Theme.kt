package com.example.wearmessenger.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.wear.compose.material.Colors
import androidx.wear.compose.material.MaterialTheme

private val DarkColors = Colors(
    primary = Color(0xFF5AA9FF),
    primaryVariant = Color(0xFF2F80ED),
    secondary = Color(0xFF7CD992),
    secondaryVariant = Color(0xFF3FA65A),
    background = Color.Black,
    surface = Color(0xFF1C1F24),
    error = Color(0xFFFF6B6B),
    onPrimary = Color(0xFF00213F),
    onSecondary = Color.Black,
    onBackground = Color.White,
    onSurface = Color.White,
    onSurfaceVariant = Color(0xFFA9B0B9),
    onError = Color.Black,
)

val MyBubble = Color(0xFF2B5278)
val MyBubbleMeta = Color(0xFFC8D3DE) // 5.4:1 on MyBubble
val TheirBubble = Color(0xFF262A30)
val UnreadBadge = Color(0xFF1A66C9) // white text 5.5:1

private val AvatarColors = listOf(
    Color(0xFFE57373), Color(0xFFFFB74D), Color(0xFF81C784), Color(0xFF4DB6AC),
    Color(0xFF64B5F6), Color(0xFF9575CD), Color(0xFFF06292), Color(0xFFA1887F),
)

fun avatarColor(name: String): Color = AvatarColors[Math.floorMod(name.lowercase().hashCode(), AvatarColors.size)]

@Composable
fun MessengerTheme(content: @Composable () -> Unit) {
    MaterialTheme(colors = DarkColors, content = content)
}
