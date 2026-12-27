package app.aethertap

import android.app.NotificationManager
import android.content.Context
import androidx.core.content.edit
import androidx.core.content.getSystemService
import org.json.JSONObject

/** The things that wait for the user while the app is out of sight, by the names the choices keep:
 * prints sent to them and games waiting an answer. The choosing lives here without Android, so the
 * tests reach it. */

/** The intent extra a tap's path comes in, from the notice to [MainActivity]. */
internal const val OPEN_EXTRA = "open"

/** The kind a word names, or null for any other word. */
internal fun noticeKindOf(word: String?): String? = word.takeIf { it in Notices.KINDS }

/** The path a tap may open, or null for any other value: the activity is exported, so any value in
 * an intent may arrive. */
internal fun openPathOf(word: String?): String? = when (word) {
    "/decks", "/games" -> word
    else -> null
}

/** The path a tap of one kind opens, and null for any other kind. */
internal fun openPath(kind: String): String? = when (kind) {
    Notices.PRINTS -> "/decks"
    Notices.GAMES -> "/games"
    else -> null
}

/** A print or a game waiting for the user, as the server's list gives it. */
internal data class WaitingPrint(val id: Long, val name: String, val from: String?)

/** What one kind's notice says: its title and the line under it, the line null when there is none. */
internal data class NoticeWords(val title: String, val text: String?)

/** What one kind's check found: the words for a notice when something new waits, and whether the
 * server lists nothing waiting at all, so a notice already shown can be cancelled. */
internal data class Check(val words: NoticeWords?, val empty: Boolean)

/** The words one kind's notice takes when at least one of it is new, and null when none is: the
 * number counts everything waiting of the kind, and [print] is the one new thing, for its name and
 * sender. */
internal fun noticeWords(kind: String, fresh: Int, total: Int, print: WaitingPrint?): NoticeWords? {
    if (fresh < 1) return null
    if (kind == Notices.PRINTS) {
        return if (fresh == 1 && print != null) {
            NoticeWords(print.from?.let { "$it sent you a print" } ?: "You received a print", print.name)
        } else {
            NoticeWords("$total prints wait for you", null)
        }
    }
    return if (fresh == 1) {
        NoticeWords("A game waits for you", "Accept it to count it, or discard it")
    } else {
        NoticeWords("$total games wait for you", null)
    }
}

/** The waiting ids none was told of yet, in the order they wait. */
internal fun freshIds(told: Set<Long>, waiting: List<Long>): List<Long> = waiting.filter { it !in told }

/** Where the choices are kept, each off until the user turns it on, and what Android says of
 * the telling. */
object Notices {
    const val PRINTS = "prints"
    const val GAMES = "games"
    val KINDS = listOf(PRINTS, GAMES)

    /** The channel the notices go on, named "Waiting for you". */
    const val CHANNEL = "waiting"

    private const val FILE = "notice"

    /** The choice kept for one kind. */
    fun kept(context: Context, kind: String): Boolean =
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(kind, false)

    /** The kinds turned on. */
    fun on(context: Context): List<String> = KINDS.filter { kept(context, it) }

    /** Keeps the choice for one kind. */
    fun set(context: Context, kind: String, on: Boolean) {
        context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit { putBoolean(kind, on) }
    }

    /** Whether Android has notifications off for the app or for the channel. */
    fun blocked(context: Context): Boolean {
        val manager = context.getSystemService<NotificationManager>() ?: return false
        if (!manager.areNotificationsEnabled()) return true
        val channel = manager.getNotificationChannel(CHANNEL) ?: return false
        return channel.importance == NotificationManager.IMPORTANCE_NONE
    }

    /** State's `notices`: the choices and whether Android blocks the telling. */
    fun state(context: Context): JSONObject = JSONObject().put("blocked", blocked(context))
        .also { state -> KINDS.forEach { state.put(it, kept(context, it)) } }
}