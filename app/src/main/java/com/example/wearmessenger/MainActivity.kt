package com.example.wearmessenger

import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import com.example.wearmessenger.data.DialogSummary
import com.example.wearmessenger.data.WifiBinder
import com.example.wearmessenger.ui.ChatScreen
import com.example.wearmessenger.ui.DialogsScreen
import com.example.wearmessenger.ui.LoginScreen
import com.example.wearmessenger.ui.MessengerTheme
import com.example.wearmessenger.ui.NewChatScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        lifecycle.addObserver(WifiBinder(this))
        setContent {
            MessengerTheme {
                MessengerApp()
            }
        }
    }
}

@Composable
fun MessengerApp(vm: MessengerViewModel = viewModel()) {
    val session by vm.session.collectAsState()
    val current = session
    if (current == null) {
        LoginScreen(vm)
    } else {
        // Fresh navigation stack per signed-in user.
        key(current.username) { MainNavigation(vm, current.username) }
    }
}

private fun chatRoute(d: DialogSummary) = "chat/${d.id}/${Uri.encode(d.peer)}"

@Composable
private fun MainNavigation(vm: MessengerViewModel, me: String) {
    val nav = rememberSwipeDismissableNavController()
    SwipeDismissableNavHost(navController = nav, startDestination = "dialogs") {
        composable("dialogs") {
            DialogsScreen(
                vm = vm,
                me = me,
                onOpen = { nav.navigate(chatRoute(it)) },
                onNewChat = { nav.navigate("new") },
            )
        }
        composable("new") {
            NewChatScreen(vm) { dialog ->
                nav.navigate(chatRoute(dialog)) { popUpTo("dialogs") }
            }
        }
        composable("chat/{id}/{peer}") { entry ->
            ChatScreen(
                vm = vm,
                me = me,
                dialogId = entry.arguments?.getString("id").orEmpty(),
                peer = entry.arguments?.getString("peer").orEmpty(),
            )
        }
    }
}
