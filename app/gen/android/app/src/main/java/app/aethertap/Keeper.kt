package app.aethertap

import java.io.File
import java.io.IOException
import java.io.InputStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.CacheControl
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** What a read answers: the status, the type, a file with the body (a path in `cache/read/`, or `""`
 * for an empty body) and the server's Content-Security-Policy, or `""`. */
data class Read(val status: Int, val type: String, val file: String, val csp: String)

/** What a [Keeper.call] answered: whether the server was reached, its status and its body as text;
 * with no answer, the body is the system's own words for why. */
data class Called(val reached: Boolean, val status: Int?, val body: String?)

private const val DECKS = "/api/decks"
private const val HEALTH = "/api/health"
private const val SIGN_IN = "/api/auth/sign-in"
private const val SIGN_OUT = "/api/auth/sign-out"
private const val RECEIVED_PRINTS = "/api/received-prints"
private const val GAMES_WAITING = "/api/games/waiting"
private const val USER = "user"
private const val SETTLED = "settled"
private const val TOLD = "told"
private const val NO_ANSWER = 599

/** How long the app, in sight and offline, waits between tries at the server. */
private const val HEALTH_EVERY_MS = 10_000L

private const val NOT_AN_ADDRESS = "This address is not valid"
private const val NOT_A_SERVER = "No Aethertap server at this address"
private const val NEEDS_NEWEST = "This server is too old for the app. Update the server first."
private const val NOT_ANSWERING = "Could not reach this address"

/** A deck's own path, the deck's number and whatever follows it. */
private val DECK_PATH = Regex("^/api/decks/(-?\\d+)(.*)$")

/**
 * The session, the kept answers and the waiting changes, and the State the page follows. A read shows
 * the kept answer when the server cannot; a change goes to the server, and one given to [wait] waits on
 * the device until it can.
 */
class Keeper(
    val api: Api,
    private val store: Store,
    cache: File,
    files: File,
    bundled: (String) -> InputStream?,
    private val later: () -> Unit,
    /** What State's `notices` says: the choices and whether Android blocks the telling. */
    private val notices: () -> JSONObject,
    /** The name this device goes by in Settings' list of phones and tablets. */
    private val device: String = "Android",
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val folder = File(cache, "read").apply {
        mkdirs()
        listFiles()?.forEach(File::delete)
    }
    private val reads = Reads(api, File(files, "web"), folder, bundled, scope)

    /** One turn for every read and write of the waiting list. */
    private val turn = Mutex()

    private val live = MutableStateFlow(JSONObject())
    val state: StateFlow<JSONObject> = live

    @Volatile private var waiting: List<Waiting> = emptyList()
    @Volatile private var settled = JSONObject()
    @Volatile private var refused: String? = null
    /** How many changes were refused since the last [takeRefused]. */
    @Volatile private var refusedCount = 0
    @Volatile private var pictures = 0L
    @Volatile private var watch: Job? = null
    /** The path a tap asked the app to open, told to the page once, the way [refused] is. */
    @Volatile private var opened: String? = null

    /** Whether the app is in sight. While it is, the notices wait: the page shows the things itself. */
    @Volatile
    var inSight = false
        private set

    init {
        scope.launch {
            turn.withLock {
                settled = store.value(SETTLED)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
            }
            refresh()
            // Back in reach: what waits goes, and the mark goes.
            api.reachable.collect { reached ->
                if (reached && waiting.isNotEmpty()) sendWaiting()
                emit()
            }
        }
    }

    // Reads.

    suspend fun read(path: String): Read = when {
        path == "/api" || path.startsWith("/api/") || path.startsWith("/api?") -> readApi(realPath(path))
        path == "/img" || path.startsWith("/img/") -> readPicture(path)
        else -> reads.read(path)
    }

    private suspend fun readApi(path: String): Read {
        val kept = store.answer(path)
        // While changes wait, only the kept answer holds them; out of reach, it comes at once.
        if (kept != null && (waiting.isNotEmpty() || !api.reachable.value)) return keptRead(kept)
        val answer = try {
            api.raw("GET", path, null)
        } catch (error: OutOfReach) {
            return kept?.let(::keptRead) ?: Read(NO_ANSWER, "text/plain", write(reason(error.cause)), "")
        }
        return answer.use {
            val type = it.header("Content-Type").orEmpty()
            val text = it.body.string()
            if (it.code == 200 && type.contains("json") && waiting.isEmpty()) store.keep(path, text)
            Read(it.code, type, write(text), it.header("Content-Security-Policy").orEmpty())
        }
    }

    private suspend fun readPicture(path: String): Read {
        val answer = try {
            if (api.reachable.value) {
                try {
                    api.raw("GET", path, null)
                } catch (_: OutOfReach) {
                    api.raw("GET", path, null, CacheControl.FORCE_CACHE)
                }
            } else {
                api.raw("GET", path, null, CacheControl.FORCE_CACHE)
            }
        } catch (_: OutOfReach) {
            return Read(NO_ANSWER, "", "", "")
        }
        return answer.use {
            // A picture the cache does not hold, asked for from the cache alone, answers 504.
            if (it.code == 504 && it.networkResponse == null) return@use Read(NO_ANSWER, "", "", "")
            val out = File.createTempFile("read", null, folder)
            withContext(Dispatchers.IO) { out.outputStream().use { file -> it.body.byteStream().copyTo(file) } }
            Read(it.code, it.header("Content-Type").orEmpty(), out.path, "")
        }
    }

    private fun keptRead(text: String) = Read(200, "application/json", write(text), "")

    private fun write(text: String): String {
        if (text.isEmpty()) return ""
        val out = File.createTempFile("read", null, folder)
        out.writeText(text)
        return out.path
    }

    /** The kept answer for a path, with a deck's local number already pointing at the real one. */
    suspend fun kept(path: String): String? = store.answer(realPath(path))

    // Changes.

    suspend fun call(method: String, path: String, body: String?): Called {
        val real = realPath(path)
        // Signing in again is how stuck changes get unstuck, so the session's calls never wait for them.
        val auth = real.startsWith("/api/auth/")
        if (!auth && !sendWaiting()) return Called(false, null, null)
        val sent = if (method == "POST" && real == SIGN_IN) signInBody(body) else body
        val called = try {
            api.raw(method, real, sent).use { Called(true, it.code, it.body.string()) }
        } catch (error: OutOfReach) {
            Called(false, null, reason(error.cause))
        }
        if (method == "POST" && real == SIGN_OUT) {
            // Out of reach too: the device lets go of the session and everything kept for it.
            api.forgetSession()
            clear()
            return if (called.reached) called else Called(true, 204, "")
        }
        if (method == "POST" && real == SIGN_IN && called.status == 200) signedIn(called.body)
        return called
    }

    /** A sign-in's body with the device's name beside what the page gave, cut to 60 characters. A body
     * that is not a JSON object goes out as it is. */
    private fun signInBody(body: String?): String? {
        val json = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return body
        return json.put("device", device.take(60)).toString()
    }

    /** Another user than the last one on this device: nothing kept for the last one stays. */
    private suspend fun signedIn(text: String?) {
        val answer = text?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        if (!answer.optBoolean("signed_in")) return
        val name = answer.optString("username").ifEmpty { return }
        val before = store.value(USER)
        if (before != null && before != name) clear()
        store.setValue(USER, name)
    }

    suspend fun wait(
        method: String,
        path: String,
        body: String?,
        about: String?,
        detail: String?,
        kind: String?,
        at: Long,
        edits: Map<String, String?>?,
    ): JSONObject {
        // Under the lock: a send that settles a deck made offline must not slip between the two.
        turn.withLock {
            val change = Waiting(0, method, realPath(path), body, kind.orEmpty(), about.orEmpty(), detail.orEmpty(), at)
            store.hold(change, edits.orEmpty().mapKeys { realPath(it.key) })
        }
        later()
        refresh()
        return live.value
    }

    /** Tries to send what waits, and answers the State after it. */
    suspend fun send(): JSONObject {
        sendWaiting()
        refresh()
        return live.value
    }

    /** For the work that sends with the app closed: whether nothing waits any more. */
    suspend fun sendAll(): Boolean = sendWaiting()

    private suspend fun sendWaiting(): Boolean {
        val done = turn.withLock {
            var next = store.waiting().firstOrNull()
            while (next != null && deliver(next)) next = store.waiting().firstOrNull()
            next == null
        }
        refresh()
        return done
    }

    private suspend fun deliver(change: Waiting): Boolean {
        try {
            // A deck made offline goes under the number it waits by as a key, so a second send of
            // it answers the deck the first send made instead of making another.
            val body = if (change.method == "POST" && change.path == DECKS) {
                JSONObject(change.body ?: "{}").put("made_key", change.at).toString()
            } else {
                change.body
            }
            val answer = api.call(change.method, change.path, body)
            store.sent(change.id)
            if (change.method == "POST" && change.path == DECKS) settle(change, answer)
        } catch (_: OutOfReach) {
            later()
            return false
        } catch (error: ApiError) {
            if (error.status == 401) return false
            // A server error is no answer, not a refusal: the change waits and is tried again later.
            if (error.status >= 500) {
                later()
                return false
            }
            store.sent(change.id)
            val about = change.about
            refusedCount += 1
            refused = if (refusedCount == 1) {
                "Your change${if (about.isEmpty()) "" else " to $about"} was not saved: ${error.message}"
            } else {
                "$refusedCount changes were not saved. The last one${if (about.isEmpty()) "" else " was to $about"}: ${error.message}"
            }
        }
        return true
    }

    /** A deck made on the device gets its number from the server; what still waits for it follows. */
    private suspend fun settle(made: Waiting, answer: String) {
        val id = try {
            JSONObject(answer).getLong("id")
        } catch (_: JSONException) {
            return
        }
        store.moveWaiting("$DECKS/${-made.at}", "$DECKS/$id")
        val next = JSONObject(settled.toString()).put((-made.at).toString(), id)
        settled = next
        store.setValue(SETTLED, next.toString())
    }

    /** A path naming a deck made offline, by the number the server has given it since. */
    private fun realPath(path: String): String {
        val match = DECK_PATH.find(path) ?: return path
        val real = settled.opt(match.groupValues[1]) ?: return path
        return "$DECKS/$real${match.groupValues[2]}"
    }

    // The server.

    suspend fun connect(address: String): JSONObject {
        val server = cleanServer(address) ?: throw ApiError(0, NOT_AN_ADDRESS)
        check(server)
        use(server)
        return live.value
    }

    /** The server forgotten, and everything kept for it. */
    suspend fun disconnect(): JSONObject {
        clear()
        reads.forget()
        api.connect(null)
        refresh()
        return live.value
    }

    /** That [server] answers as an Aethertap whose interface knows the app. */
    private suspend fun check(server: String) = withContext(Dispatchers.IO) {
        fun get(path: String) = try {
            api.client.newCall(Request.Builder().url(server + path).build()).execute()
        } catch (error: IOException) {
            throw ApiError(0, withReason(NOT_ANSWERING, error))
        } catch (_: IllegalArgumentException) {
            throw ApiError(0, NOT_AN_ADDRESS)
        }
        val health = get(HEALTH).use { if (it.isSuccessful) it.body.string() else "" }
        if (runCatching { JSONObject(health).has("status") }.getOrDefault(false).not()) throw ApiError(0, NOT_A_SERVER)
        val page = get("/").use { it.body.string() }
        if (!page.contains("name=\"aethertap-app\"")) throw ApiError(0, NEEDS_NEWEST)
    }

    private suspend fun use(server: String) {
        if (server != api.server) {
            clear()
            reads.forget()
        }
        api.connect(server)
        refresh()
    }

    /** Everything kept for this server goes: signing out, or another server or user. */
    private suspend fun clear() {
        turn.withLock { store.clear() }
        settled = JSONObject()
        refresh()
    }

    suspend fun clearPictures(): JSONObject {
        withContext(Dispatchers.IO) { api.client.cache?.evictAll() }
        refresh()
        return live.value
    }

    /** While the app is in sight and the server out of reach, it is asked again every ten seconds. */
    fun onForeground(seen: Boolean) {
        inSight = seen
        watch?.cancel()
        watch = if (!seen) {
            null
        } else {
            // Back in sight, the State is read again, the notices with it.
            scope.launch { refresh() }
            scope.launch {
                while (isActive) {
                    if (!api.reachable.value) {
                        runCatching { api.raw("GET", HEALTH, null).close() }
                        if (api.reachable.value) sendWaiting()
                    }
                    delay(HEALTH_EVERY_MS)
                }
            }
        }
    }

    // The notices.

    /** One kind's check, as the worker asks it: what the server lists as waiting, the ids none was
     * told of yet, and the words the notice takes; the ids that wait now are kept as told, so the
     * ones that no longer wait are dropped. Null when nothing is new or the server could not be
     * asked: out of reach, an error, 401 included. The call goes past [Api]'s reach and sign-out
     * count, so a check says nothing of itself to the page and the session stays. */
    internal suspend fun checkNotices(kind: String): NoticeWords? {
        val path = when (kind) {
            Notices.PRINTS -> RECEIVED_PRINTS
            else -> GAMES_WAITING
        }
        val text = ask(path) ?: return null
        val list = try {
            JSONArray(text)
        } catch (_: JSONException) {
            return null
        }
        val waiting = when (kind) {
            Notices.PRINTS -> printsWaiting(list)
            else -> gamesWaiting(list)
        } ?: return null
        val ids = waiting.map { it.id }
        val fresh = freshIds(toldIds(kind), ids)
        tellIds(kind, ids)
        if (fresh.isEmpty()) return null
        return noticeWords(kind, fresh.size, ids.size, waiting.first { it.id == fresh.first() })
    }

    /** The prints waiting for the user, as the server's list gives them, or null when the list is
     * not one it gave. */
    private fun printsWaiting(list: JSONArray): List<WaitingPrint>? = try {
        (0 until list.length()).mapNotNull { i ->
            val item = list.optJSONObject(i) ?: return@mapNotNull null
            if (!item.optBoolean("waiting")) return@mapNotNull null
            WaitingPrint(
                item.getLong("id"),
                item.optString("name"),
                if (item.isNull("from")) null else item.optString("from"),
            )
        }
    } catch (_: JSONException) {
        null
    }

    /** The games waiting for the user, by their id, or null when the list is not one it gave. */
    private fun gamesWaiting(list: JSONArray): List<WaitingPrint>? = try {
        (0 until list.length()).map { WaitingPrint(list.getJSONObject(it).getLong("id"), "", null) }
    } catch (_: JSONException) {
        null
    }

    /** One waiting list from the server, as text, or null when it could not be asked. */
    private suspend fun ask(path: String): String? = withContext(Dispatchers.IO) {
        try {
            api.client.newCall(Request.Builder().url(api.url(path)).build()).execute().use { answer ->
                if (answer.isSuccessful) answer.body.string() else null
            }
        } catch (_: IOException) {
            null
        }
    }

    /** The ids told of one kind, kept with the store so [clear] forgets them. */
    private suspend fun toldIds(kind: String): Set<Long> = turn.withLock {
        val kept = store.value(TOLD).orEmpty()
        runCatching {
            val array = JSONObject(kept).optJSONArray(kind) ?: JSONArray()
            (0 until array.length()).map { array.getLong(it) }.toSet()
        }.getOrDefault(emptySet())
    }

    /** Keeps the ids that wait now as told; the ones that no longer wait go with the keeping. */
    private suspend fun tellIds(kind: String, ids: List<Long>) = turn.withLock {
        val told = runCatching { JSONObject(store.value(TOLD).orEmpty()) }.getOrDefault(JSONObject())
        val array = JSONArray()
        ids.forEach { array.put(it) }
        told.put(kind, array)
        store.setValue(TOLD, told.toString())
    }

    // The State.

    /** The refusal goes to the page once. */
    fun takeRefused() {
        if (refused == null) return
        refused = null
        refusedCount = 0
        emit()
    }

    /** The path a tap asked the app to open; the page opens it once, the way [takeRefused] says a
     * refusal once. */
    fun opened(path: String) {
        opened = path
        emit()
    }

    /** The opening goes to the page once. */
    fun takeOpen() {
        if (opened == null) return
        opened = null
        emit()
    }

    /** The choice of being told changed: the State is read again, carrying it, so a command that
     * kept it answers with the new one and not the one before. */
    fun noticesChanged() {
        emit()
    }

    private suspend fun refresh() {
        waiting = store.waiting()
        pictures = withContext(Dispatchers.IO) { runCatching { api.client.cache?.size() ?: 0L }.getOrDefault(0L) }
        emit()
    }

    private fun emit() {
        val list = JSONArray()
        for (change in waiting) {
            list.put(
                JSONObject()
                    .put("id", change.id)
                    .put("method", change.method)
                    .put("path", change.path)
                    .put("kind", change.kind)
                    .put("about", change.about)
                    .put("detail", change.detail)
                    .put("at", change.at),
            )
        }
        live.value = JSONObject()
            .put("server", api.server ?: JSONObject.NULL)
            .put("offline", !api.reachable.value)
            .put("waiting", list)
            .put("refused", refused ?: JSONObject.NULL)
            .put("settled", settled)
            .put("pictures", pictures)
            .put("notices", notices())
            .put("open", opened ?: JSONObject.NULL)
    }
}
