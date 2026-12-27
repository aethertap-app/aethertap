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
private const val ME = "/api/auth/me"
private const val SIGN_IN = "/api/auth/sign-in"
private const val SIGN_OUT = "/api/auth/sign-out"
private const val PASSKEY_SIGN_IN = "/api/auth/passkey/sign-in/finish"
private const val SET_PASSWORD = "/api/auth/password"
private const val CHOOSE_NAME = "/api/auth/name"
private const val TOTP_CONFIRM = "/api/auth/totp/confirm"
private const val RECEIVED_PRINTS = "/api/received-prints"
private const val GAMES_WAITING = "/api/games/waiting"
private const val USER = "user"
private const val SETTLED = "settled"
private const val TOLD = "told"
private const val REFUSED = "refused"
private const val NO_ANSWER = 599

/** How long the app, in sight and offline, waits between tries at the server. */
private const val HEALTH_EVERY_MS = 10_000L

private const val NOT_AN_ADDRESS = "This address is not valid"
private const val NOT_A_SERVER = "No Aethertap server at this address"
private const val NEEDS_NEWEST = "This server is too old for the app. Update the server first."
private const val NOT_ANSWERING = "Could not reach this address"

/** A deck's own path, the deck's number and whatever follows it. */
private val DECK_PATH = Regex("^/api/decks/(-?\\d+)(.*)$")

/** A print's own path, with its number. */
private val PRINT_PATH = Regex("^/api/prints/-?\\d+$")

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
    /** Which moment each print's changes went out by and were accepted at, and what the answer
     * said: the moments a change given to [call] or [wait] takes on before it goes out. */
    @Volatile private var moved: Map<String, Map<Long, Long>> = emptyMap()
    @Volatile private var refused: String? = null
    /** How many changes were refused since the last [takeRefused]. */
    @Volatile private var refusedCount = 0
    @Volatile private var pictures = 0L
    @Volatile private var watch: Job? = null
    /** The path a tap asked the app to open, told to the page once, the way [refused] is. */
    @Volatile private var opened: String? = null
    /** The server holds the session: a password or two factor comes first, and the queue waits for
     * the next sign in. */
    @Volatile private var held = false
    /** The session ended while changes waited: the page is told to ask again who is signed in. */
    @Volatile private var ended = false

    /** Whether the app is in sight. While it is, the notices wait: the page shows the things itself. */
    @Volatile
    var inSight = false
        private set

    init {
        scope.launch {
            turn.withLock {
                settled = store.value(SETTLED)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
                // The words of a refusal stay until the page takes them, and the hold of the last
                // answer to "who is signed in" is what the queue starts with.
                refused = store.value(REFUSED)
                held = store.answer(ME)?.let { runCatching { JSONObject(it) }.getOrNull() }?.let(::hasToAnswer) ?: false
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
        // Who is signed in is asked of the server whenever it is in reach, also while changes wait:
        // a kept answer would hide a session that ended. Out of reach, the kept answer comes at
        // once, as for every other path; only the rule "changes wait" does not hold for it.
        val who = path == ME
        if (kept != null && (!api.reachable.value || (waiting.isNotEmpty() && !who))) return keptRead(kept)
        val answer = try {
            api.raw("GET", path, null)
        } catch (error: OutOfReach) {
            return kept?.let(::keptRead) ?: Read(NO_ANSWER, "text/plain", write(reason(error.cause)), "")
        }
        return answer.use {
            val type = it.header("Content-Type").orEmpty()
            val text = it.body.string()
            if (it.code == 200 && type.contains("json") && (who || waiting.isEmpty())) {
                store.keep(path, text)
                // The kept answer to "who is signed in" says whether the session still has a
                // password, a name or two factor to answer, and the queue follows it.
                if (who) {
                    val me = runCatching { JSONObject(text) }.getOrNull()
                    if (me != null) {
                        val wasHeld = held
                        held = hasToAnswer(me)
                        if (me.optBoolean("signed_in")) takeName(me)
                        // A hold that ends here lets what waits go at once, without waiting for
                        // the next change or loss of connection.
                        if (wasHeld && !held && waiting.isNotEmpty()) sendWaiting()
                    }
                }
            }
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
        val print = method == "PATCH" && PRINT_PATH.matches(real)
        val given = if (method == "POST" && real == SIGN_IN) signInBody(body) else body
        // What waits went out first and may have moved the print on: this save takes its moment on.
        val sent = if (print) carryInto(real, given) else given
        val called = try {
            api.raw(method, real, sent).use { Called(true, it.code, it.body.string()) }
        } catch (error: OutOfReach) {
            Called(false, null, reason(error.cause))
        }
        if (print && called.reached && called.status != null && called.status in 200..299) {
            // The save's answer is what its moment became; it is remembered under the turn, beside
            // the sends it may have crossed.
            turn.withLock { remember(real, sent, called.body.orEmpty()) }
        }
        if (method == "POST" && real == SIGN_OUT) {
            // Out of reach too: the device lets go of the session and everything kept for it.
            api.forgetSession()
            clear()
            return if (called.reached) called else Called(true, 204, "")
        }
        if (method == "POST" && auth && called.status == 200) {
            // Under the turn, so a send that wakes with the app cannot keep an older answer to
            // "who is signed in" over the one kept here.
            turn.withLock {
                when (real) {
                    // A sign in: its answer is who is signed in from now on, and another user's
                    // sign in forgets what was kept for the last one.
                    SIGN_IN, PASSKEY_SIGN_IN -> signedIn(called.body)
                    // A password set or a name chosen ends a hold the same way a sign in does.
                    SET_PASSWORD, CHOOSE_NAME -> answered(called.body)
                    // Two factor confirmed: the hold is over.
                    TOTP_CONFIRM -> held = false
                }
                // What waits goes on by itself once the session has nothing left to answer.
                sendNow()
            }
            refresh()
        }
        return called
    }

    /** A sign-in's body with the device's name beside what the page gave, cut to 60 characters. A body
     * that is not a JSON object goes out as it is. */
    private fun signInBody(body: String?): String? {
        val json = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return body
        return json.put("device", device.take(60)).toString()
    }

    /** Another user than the last one on this device: nothing kept for the last one stays. The
     * answer is kept as the answer to "who is signed in", so the app opens on the user's own data
     * even where the server cannot be reached. */
    private suspend fun signedIn(text: String?) {
        val answer = text?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        ended = false
        if (!answer.optBoolean("signed_in")) {
            // The password was right and a two factor code is still wanted.
            held = true
            return
        }
        val name = answer.optString("username").ifEmpty { return }
        val before = store.value(USER)
        if (before != null && before != name) clearNow()
        keepMe(answer)
    }

    /** After a password is set or a name chosen: the answer is kept as the answer to "who is signed
     * in", and the hold follows whatever it still asks for. */
    private suspend fun answered(text: String?) {
        val answer = text?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        keepMe(answer)
    }

    /** Keeps a signed in answer as the answer to "who is signed in", with `signed_in: true` added. */
    private suspend fun keepMe(answer: JSONObject) {
        if (!answer.optBoolean("signed_in")) return
        store.keep(ME, answer.put("signed_in", true).toString())
        takeName(answer)
        held = hasToAnswer(answer)
    }

    /** The name this device goes by follows a signed in answer: it is the same session, so the same
     * person, under whatever name they go by now; a name chosen or renamed mid-session is not
     * another user at the next sign in. */
    private suspend fun takeName(answer: JSONObject) {
        val name = answer.optString("username")
        if (name.isNotEmpty()) store.setValue(USER, name)
    }

    /** Whether an answer to "who is signed in" still says a password, a name or two factor is
     * wanted; while it does, nothing is sent. */
    private fun hasToAnswer(answer: JSONObject): Boolean =
        answer.optBoolean("must_change_password") ||
            answer.optBoolean("must_choose_name") ||
            answer.optBoolean("must_set_totp")

    /** Asks the server who is signed in and keeps the answer, so a session that ended is not kept
     * as one that did. The answer, or null when there is no 200 to read. */
    private suspend fun askMe(): JSONObject? {
        val text = try {
            api.raw("GET", ME, null).use { if (it.code == 200) it.body.string() else null }
        } catch (_: OutOfReach) {
            null
        } ?: return null
        val answer = runCatching { JSONObject(text) }.getOrNull() ?: return null
        store.keep(ME, answer.toString())
        if (answer.optBoolean("signed_in")) takeName(answer)
        return answer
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
            val real = realPath(path)
            // The print may have moved on while this change was made: its moment takes on through
            // the ones the server has accepted since.
            val held = if (method == "PATCH" && PRINT_PATH.matches(real)) carryInto(real, body) else body
            val change = Waiting(0, method, real, held, kind.orEmpty(), about.orEmpty(), detail.orEmpty(), at)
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
        val done = turn.withLock { sendNow() }
        refresh()
        return done
    }

    /** Sends what waits, in order. The turn is held by the caller; this is for callers that hold
     * it already. */
    private suspend fun sendNow(): Boolean {
        // Nothing goes while the session still has a password, a name or two factor to answer.
        if (held) return false
        var next = store.waiting().firstOrNull()
        while (next != null && deliver(next)) next = store.waiting().firstOrNull()
        return next == null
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
            // The number the deck waits by is settled before the change leaves the queue: a process
            // that ends in between still finds what waits pointing at the real deck, and sending
            // the deck again makes one deck, for the server knows the key.
            if (change.method == "POST" && change.path == DECKS) settle(change, answer)
            // A print the server took moves the moment on for what still waits for the same print,
            // before the sent one leaves the queue, as the deck's number is settled.
            if (change.method == "PATCH" && PRINT_PATH.matches(change.path)) carryMoment(change, answer)
            store.sent(change.id)
        } catch (_: OutOfReach) {
            later()
            return false
        } catch (error: ApiError) {
            // The session ended: what waits keeps, the page is told to ask again who is signed in,
            // and the kept answer to that question is made fresh at once.
            if (error.status == 401) {
                ended = true
                askMe()
                return false
            }
            // A 403 is a hold when the session is held, and a plain refusal when it is not; ask
            // who is signed in to tell them apart.
            if (error.status == 403) {
                val me = askMe()
                // No answer, or a session with a password, a name or two factor to answer: the
                // server holds it. What waits keeps, and the queue stops until the hold ends.
                if (me == null || (me.optBoolean("signed_in") && hasToAnswer(me))) {
                    held = true
                    return false
                }
                // Nobody signed in: the session ended, as with a 401.
                if (!me.optBoolean("signed_in")) {
                    ended = true
                    return false
                }
                // Signed in with nothing to answer: this 403 refuses this change alone, and it
                // drops and is said like any other refusal.
            } else if (error.status == 408 || error.status == 429 || error.status in 300..399 || error.status >= 500) {
                // "Not now" answers: the change waits and is tried again later.
                later()
                return false
            }
            // Any other refusal drops the change, and says so.
            store.sent(change.id)
            val about = change.about
            refusedCount += 1
            refused = if (refusedCount == 1) {
                "Your change${if (about.isEmpty()) "" else " to $about"} was not saved: ${error.message}"
            } else {
                "$refusedCount changes were not saved. The last one${if (about.isEmpty()) "" else " was to $about"}: ${error.message}"
            }
            // The words stay in the store until the page takes them, so a refusal survives the app
            // ending before the page has heard it.
            store.setValue(REFUSED, refused)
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

    /** What still waits for the print the server just took: the moment the sent change went out by
     * became the answer's and is remembered for the changes that are not waiting yet, and the ones
     * that wait take that answer's moment, before the sent one leaves the queue, as the deck's
     * number is settled. */
    private suspend fun carryMoment(sent: Waiting, answer: String) {
        val at = try {
            JSONObject(answer).getLong("updated_at")
        } catch (_: JSONException) {
            return
        }
        remember(sent.path, sent.body, answer)
        for (next in store.waiting()) {
            if (next.id == sent.id || next.path != sent.path) continue
            val body = next.body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: continue
            if (!body.has("updated_at")) continue
            store.updateBody(next.id, body.put("updated_at", at).toString())
        }
    }

    /** The moment a change's body carries, or null when it carries none. */
    private fun momentIn(body: String?): Long? =
        body?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?.takeIf { it.has("updated_at") }
            ?.getLong("updated_at")

    /** The newest moment the chain from `from` ends at, or null when `from` is not one this device
     * sent and had accepted. */
    private fun takenOn(chain: Map<Long, Long>, from: Long): Long? {
        if (from !in chain) return null
        val seen = mutableSetOf(from)
        var next = from
        while (true) {
            val after = chain[next] ?: return next
            if (!seen.add(after)) return next
            next = after
        }
    }

    /** A print change's body with its moment taken on through the ones the server accepted since:
     * 5 became 9 and 9 became 10, and a change carrying 5 goes out by 10. A moment this device
     * never sent and had accepted goes out as it is, so a change from another device is still
     * refused. */
    private fun carryInto(path: String, body: String?): String? {
        val json = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return body
        if (!json.has("updated_at")) return body
        val to = takenOn(moved[path].orEmpty(), json.getLong("updated_at")) ?: return body
        return json.put("updated_at", to).toString()
    }

    /** Remembers that the moment a print change went out by was accepted as the answer's; only the
     * moments that lead to the newest one are kept, so the list stays small. */
    private fun remember(path: String, body: String?, answer: String) {
        val from = momentIn(body) ?: return
        val to = try {
            JSONObject(answer).getLong("updated_at")
        } catch (_: JSONException) {
            return
        }
        val chain = moved[path].orEmpty().toMutableMap()
        chain[from] = to
        val newest = chain.values.max()
        moved = moved + (path to chain.filterKeys { takenOn(chain, it) == newest })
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
        turn.withLock { clearNow() }
        refresh()
    }

    /** The clearing itself, for callers that hold the turn already. */
    private suspend fun clearNow() {
        store.clear()
        settled = JSONObject()
        moved = emptyMap()
        refused = null
        refusedCount = 0
        held = false
        ended = false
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
     * ones that no longer wait are dropped. The words are null when nothing is new or the server
     * could not be asked; [Check.empty] says when the server lists nothing waiting at all, so a
     * notice already shown can be cancelled. The call goes past [Api]'s reach and sign-out count,
     * so a check says nothing of itself to the page and the session stays. */
    internal suspend fun checkNotices(kind: String): Check {
        val path = when (kind) {
            Notices.PRINTS -> RECEIVED_PRINTS
            else -> GAMES_WAITING
        }
        val text = ask(path) ?: return Check(null, false)
        val list = try {
            JSONArray(text)
        } catch (_: JSONException) {
            return Check(null, false)
        }
        val waiting = when (kind) {
            Notices.PRINTS -> printsWaiting(list)
            else -> gamesWaiting(list)
        } ?: return Check(null, false)
        val ids = waiting.map { it.id }
        val fresh = freshIds(toldIds(kind), ids)
        tellIds(kind, ids)
        if (ids.isEmpty()) return Check(null, true)
        if (fresh.isEmpty()) return Check(null, false)
        return Check(noticeWords(kind, fresh.size, ids.size, waiting.first { it.id == fresh.first() }), false)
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
        val words = refused ?: return
        refused = null
        refusedCount = 0
        // The store's copy goes too, but only while it still holds these very words: a refusal
        // made after this one must not be cleared with it.
        scope.launch { store.clearValue(REFUSED, words) }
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
            .put("ended", ended)
            .put("notices", notices())
            .put("open", opened ?: JSONObject.NULL)
    }
}
