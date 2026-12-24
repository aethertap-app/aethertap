package app.aethertap

import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The [Keeper] and its [Reads] against a MockWebServer and an in-memory [Store] fake. */
class KeeperTest {
    @get:Rule val temp = TemporaryFolder()

    private class World(val store: FakeStore, val api: Api, val keeper: Keeper, val saved: Saved)

    private fun world(
        server: MockWebServer,
        device: String = "Android",
        notices: () -> JSONObject = { JSONObject() },
    ): World {
        val store = FakeStore()
        val saved = object : Saved {
            override var server: String? = server.url("/").toString().trimEnd('/')
            override var cookie: String? = null
            override val cacheDirectory: File = File(temp.root, "client").apply { mkdirs() }
        }
        val api = Api(saved)
        val keeper = Keeper(
            api = api,
            store = store,
            cache = File(temp.root, "cache").apply { mkdirs() },
            files = File(temp.root, "files").apply { mkdirs() },
            bundled = { null },
            later = {},
            notices = notices,
            device = device,
        )
        return World(store, api, keeper, saved)
    }

    private fun started(): MockWebServer = MockWebServer().apply { start() }

    private fun json(text: String): MockResponse =
        MockResponse.Builder().body(text).addHeader("Content-Type", "application/json").build()

    @Test
    fun `a kept answer is read back when the server is gone`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"name":"deck one"}"""))
        val world = world(server)
        assertEquals(200, world.keeper.read("/api/decks/1").status)

        server.close()

        val again = world.keeper.read("/api/decks/1")
        assertEquals(200, again.status)
        assertEquals("""{"name":"deck one"}""", File(again.file).readText())
    }

    @Test
    fun `while a change waits, the read answers the kept copy`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"name":"kept"}"""))
        val world = world(server)
        val first = world.keeper.read("/api/decks/1")
        assertEquals("""{"name":"kept"}""", File(first.file).readText())

        world.keeper.wait("PUT", "/api/decks/1", "{}", "the deck", "a change", "deck", 7, null)
        server.enqueue(json("""{"name":"fresh"}"""))

        val second = world.keeper.read("/api/decks/1")
        assertEquals(200, second.status)
        assertEquals("""{"name":"kept"}""", File(second.file).readText())
        assertEquals(1, server.requestCount)
        assertEquals("""{"name":"kept"}""", world.store.answer("/api/decks/1"))
    }

    @Test
    fun `two waiting changes go out in order when the server is back`() = runBlocking {
        val gone = started()
        val world = world(gone)
        gone.close()
        world.keeper.read("/api/health")
        world.keeper.wait("PATCH", "/api/decks/1", "{}", "one", "a change", "deck", 8, null)
        world.keeper.wait("DELETE", "/api/decks/2/cards/4", null, "two", "a change", "card", 9, null)

        val back = started()
        back.enqueue(MockResponse.Builder().build())
        back.enqueue(MockResponse.Builder().build())
        world.api.connect(back.url("/").toString().trimEnd('/'))
        world.keeper.send()

        assertEquals(2, back.requestCount)
        val sent = (0 until 2).map { back.takeRequest().let { request -> request.method + " " + request.target } }
        assertEquals(listOf("PATCH /api/decks/1", "DELETE /api/decks/2/cards/4"), sent)
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `a waiting change answered 404 is dropped and said`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(404).build())
        val world = world(server)
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

        world.keeper.send()

        assertEquals(
            "Your change to The card was not saved: The server returned an error: 404 Client Error",
            world.keeper.state.value.getString("refused"),
        )
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `a server out of reach is said with the system's own reason`() = runBlocking {
        val server = started()
        val world = world(server)
        val address = server.url("/").toString().trimEnd('/')
        server.close()

        val read = world.keeper.read("/api/decks")
        assertEquals(599, read.status)
        assertTrue(File(read.file).readText().startsWith("Failed to connect"))
        val error = runCatching { world.keeper.connect(address) }.exceptionOrNull()
        assertTrue(error?.message.orEmpty().startsWith("Could not reach this address: Failed to connect"))
        assertEquals("Something went wrong", errorText(IllegalStateException()))
        assertEquals("Something went wrong: No space left", errorText(IllegalStateException("No space left")))
    }

    @Test
    fun `a waiting change answered 500 stays waiting`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(500).build())
        val world = world(server)
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

        world.keeper.send()

        assertEquals(listOf("/api/decks/1/cards/3"), world.store.waiting().map { it.path })
        assertEquals(JSONObject.NULL, world.keeper.state.value.opt("refused"))
    }

    @Test
    fun `a deck made offline gets its number from the server`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"id":42}"""))
        server.enqueue(MockResponse.Builder().build())
        server.enqueue(json("""{"name":"new deck"}"""))
        val world = world(server)
        world.keeper.wait("POST", "/api/decks", "{}", "a deck", "made offline", "deck", 5, null)
        world.keeper.wait("PUT", "/api/decks/-5/cards/1", "{}", "a card", "on the new deck", "card", 6, null)

        world.keeper.send()

        val first = server.takeRequest()
        assertEquals("/api/decks", first.target)
        // The deck goes under the key it waits by, so a second send cannot make a second deck.
        assertEquals(5L, JSONObject(requireNotNull(first.body).utf8()).getLong("made_key"))
        assertEquals("/api/decks/42/cards/1", server.takeRequest().target)
        assertEquals(200, world.keeper.read("/api/decks/42").status)
        assertEquals("""{"name":"new deck"}""", world.keeper.kept("/api/decks/-5"))
    }

    @Test
    fun `two waiting changes answered 404 say how many were not saved`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(404).build())
        server.enqueue(MockResponse.Builder().code(404).build())
        val world = world(server)
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)
        world.keeper.wait("DELETE", "/api/decks/2/cards/4", null, "Another card", "on deck two", "card", 7, null)

        world.keeper.send()

        assertEquals(
            "2 changes were not saved. The last one was to Another card: The server returned an error: 404 Client Error",
            world.keeper.state.value.getString("refused"),
        )
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `another user's sign-in clears what was kept, the same user's does not`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"signed_in":true,"username":"b"}"""))
        val world = world(server)
        world.store.keep("/api/decks/1", """{"name":"old"}""")
        world.store.hold(
            Waiting(1, "PUT", "/api/decks/1/cards/3", "{}", "card", "The card", "on deck one", 6),
            emptyMap(),
        )
        world.store.setValue("user", "a")

        val called = world.keeper.call("POST", "/api/auth/sign-in", """{"username":"b"}""")

        assertEquals(Called(true, 200, """{"signed_in":true,"username":"b"}"""), called)
        assertNull(world.store.answer("/api/decks/1"))
        assertTrue(world.store.waiting().isEmpty())
        assertEquals("b", world.store.value("user"))

        server.enqueue(json("""{"signed_in":true,"username":"b"}"""))
        world.store.keep("/api/decks/1", """{"name":"new"}""")
        world.store.hold(
            Waiting(2, "PUT", "/api/decks/1/cards/3", "{}", "card", "The card", "on deck one", 7),
            emptyMap(),
        )

        world.keeper.call("POST", "/api/auth/sign-in", """{"username":"b"}""")

        assertEquals("""{"name":"new"}""", world.store.answer("/api/decks/1"))
        assertEquals(1, world.store.waiting().size)
    }

    @Test
    fun `a sign-in goes with the device's name beside what the page gave`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"signed_in":true,"username":"b"}"""))
        val world = world(server, "Pixel tablet")

        world.keeper.call(
            "POST",
            "/api/auth/sign-in",
            """{"username":"b","password":"hunter2","code":"482913"}""",
        )

        val sent = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertEquals("b", sent.getString("username"))
        assertEquals("hunter2", sent.getString("password"))
        assertEquals("482913", sent.getString("code"))
        assertEquals("Pixel tablet", sent.getString("device"))
    }

    @Test
    fun `a sign-in body that is not a JSON object goes out as it is`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().build())
        val world = world(server, "Pixel tablet")

        world.keeper.call("POST", "/api/auth/sign-in", "not json")

        assertEquals("not json", requireNotNull(server.takeRequest().body).utf8())
    }

    @Test
    fun `another change goes without the device's name`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().build())
        val world = world(server, "Pixel tablet")

        world.keeper.call("POST", "/api/decks", """{"name":"one"}""")

        val sent = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertFalse(sent.has("device"))
    }

    @Test
    fun `safeListed keeps a path under the folder`() {
        assertFalse(safeListed("/../x"))
        assertFalse(safeListed("x"))
        assertTrue(safeListed("/assets/a.js"))
    }

    @Test
    fun `a check answered 401 keeps the session`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(401).build())
        val world = world(server)
        world.saved.cookie = "session=abc"
        assertTrue(world.api.hasSession)

        assertNull(world.keeper.checkNotices(Notices.PRINTS))

        assertTrue(world.api.hasSession)
        assertEquals("session=abc", world.saved.cookie)
        assertEquals(0, world.api.signedOut.value)
        assertFalse(world.keeper.state.value.optBoolean("offline"))
    }

    @Test
    fun `another server forgets what was told`() = runBlocking {
        val server = started()
        server.enqueue(json("""[{"id":7,"name":"a print","from":"Bren","waiting":true}]"""))
        val world = world(server)
        world.saved.cookie = "session=abc"

        assertEquals(
            NoticeWords("Bren sent you a print", "a print"),
            world.keeper.checkNotices(Notices.PRINTS),
        )

        val other = started()
        other.enqueue(json("""{"status":"ok"}"""))
        other.enqueue(MockResponse.Builder().body("""<html><meta name="aethertap-app"></html>""").build())
        world.keeper.connect(other.url("/").toString().trimEnd('/'))
        assertNull(world.store.value("told"))

        // The same print waits on the new server, and is told of again.
        other.enqueue(json("""[{"id":7,"name":"a print","from":"Bren","waiting":true}]"""))
        assertEquals(
            NoticeWords("Bren sent you a print", "a print"),
            world.keeper.checkNotices(Notices.PRINTS),
        )
    }

    @Test
    fun `an id that no longer waits is dropped from the told`() = runBlocking {
        val server = started()
        server.enqueue(
            json(
                """[{"id":7,"name":"a print","from":"Bren","waiting":true},{"id":8,"name":"another","waiting":true}]""",
            ),
        )
        val world = world(server)
        world.saved.cookie = "session=abc"
        world.store.setValue("told", """{"prints":[8,99]}""")

        assertEquals(
            NoticeWords("Bren sent you a print", "a print"),
            world.keeper.checkNotices(Notices.PRINTS),
        )

        val told = JSONObject(requireNotNull(world.store.value("told"))).getJSONArray("prints")
        assertEquals(listOf(7L, 8L), (0 until told.length()).map { told.getLong(it) })
    }

    @Test
    fun `the state carries the new notices after the choice is kept`() = runBlocking {
        val server = started()
        var prints = false
        val world = world(server, notices = { JSONObject().put("prints", prints) })
        world.keeper.noticesChanged()
        assertEquals(false, world.keeper.state.value.getJSONObject("notices").getBoolean("prints"))

        prints = true
        world.keeper.noticesChanged()

        assertEquals(true, world.keeper.state.value.getJSONObject("notices").getBoolean("prints"))
    }
}

/** The [Store] in memory, for the tests: the same answers, waiting changes and values, with no device. */
private class FakeStore : Store {
    private val lock = Mutex()
    private val answers = mutableMapOf<String, String>()
    private val changes = mutableListOf<Waiting>()
    private val values = mutableMapOf<String, String>()
    private var nextId = 1L

    override suspend fun answer(path: String): String? = lock.withLock { answers[path] }

    override suspend fun keep(path: String, text: String) = lock.withLock { answers[path] = text }

    override suspend fun forget(path: String) = lock.withLock {
        val gone = answers.keys.filter { it == path || it.startsWith("$path/") || it.startsWith("$path?") }
        gone.forEach { answers.remove(it) }
    }

    override suspend fun waiting(): List<Waiting> = lock.withLock { changes.toList() }

    override suspend fun hold(change: Waiting, edits: Map<String, String?>): Long = lock.withLock {
        val id = nextId
        nextId += 1
        changes.add(change.copy(id = id))
        for ((path, text) in edits) {
            if (text == null) answers.remove(path) else answers[path] = text
        }
        id
    }

    override suspend fun sent(id: Long) {
        lock.withLock { changes.removeAll { it.id == id } }
    }

    override suspend fun moveWaiting(from: String, to: String) = lock.withLock {
        changes.replaceAll {
            when {
                it.path == from -> it.copy(path = to)
                it.path.startsWith("$from/") -> it.copy(path = to + it.path.removePrefix(from))
                else -> it
            }
        }
    }

    override suspend fun value(name: String): String? = lock.withLock { values[name] }

    override suspend fun setValue(name: String, text: String?) {
        lock.withLock { if (text == null) values.remove(name) else values[name] = text }
    }

    override suspend fun clear() = lock.withLock {
        answers.clear()
        changes.clear()
        values.clear()
    }
}