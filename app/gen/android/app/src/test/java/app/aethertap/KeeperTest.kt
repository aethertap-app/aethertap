package app.aethertap

import java.io.File
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A page of the interface, as the app knows it. */
private const val PAGE = """<html><meta name="aethertap-app"></html>"""

/** Answers to "who is signed in", for the tests that read them by what they say. */
private const val FREE_ME =
    """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":1,"username":"wise","is_admin":false,"look":null}"""
private const val HELD_ME =
    """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":true,"id":1,"username":"wise","is_admin":false,"look":null}"""
private const val SIGNED_OUT_ME =
    """{"signed_in":false,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":null,"username":null,"is_admin":false,"look":null}"""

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
        // Twice: the keeper may send what waits as soon as it wakes, ahead of this test.
        repeat(2) { server.enqueue(json("""{"signed_in":true,"username":"b"}""")) }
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

        repeat(2) { server.enqueue(json("""{"signed_in":true,"username":"b"}""")) }
        server.enqueue(MockResponse.Builder().build())
        server.enqueue(MockResponse.Builder().build())
        world.store.keep("/api/decks/1", """{"name":"new"}""")
        world.store.hold(
            Waiting(2, "PUT", "/api/decks/1/cards/3", "{}", "card", "The card", "on deck one", 7),
            emptyMap(),
        )

        world.keeper.call("POST", "/api/auth/sign-in", """{"username":"b"}""")

        assertEquals("""{"name":"new"}""", world.store.answer("/api/decks/1"))
        // The same user's sign in does not clear the waiting change; it goes to the server.
        assertTrue(world.store.waiting().isEmpty())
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
    fun `a 401 in the queue keeps the change, tells the page, and the queue goes on after a sign in`() = runBlocking {
        val server = started()
        // The answers go by what is asked, not by an order: the keeper may send what waits as soon
        // as it wakes, ahead of this test, and a sign in may come between.
        var signedIn = false
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.target == "/api/auth/sign-in" -> {
                    signedIn = true
                    json(
                        """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":1,"username":"wise","is_admin":false,"look":null}""",
                    )
                }
                request.target == "/api/auth/me" ->
                    json(
                        """{"signed_in":false,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":null,"username":null,"is_admin":false,"look":null}""",
                    )
                request.method == "PATCH" && signedIn -> MockResponse.Builder().build()
                request.method == "PATCH" -> MockResponse.Builder().code(401).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val world = world(server)
        world.saved.cookie = "session=abc"
        world.keeper.wait("PATCH", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

        world.keeper.send()

        // The change waits, the page is told the session ended, and the kept answer says nobody.
        assertEquals(listOf("/api/decks/1/cards/3"), world.store.waiting().map { it.path })
        assertTrue(world.keeper.state.value.getBoolean("ended"))
        assertFalse(JSONObject(requireNotNull(world.store.answer("/api/auth/me"))).getBoolean("signed_in"))

        // A sign in ends it: the kept answer says the user, and the queue goes on by itself.
        world.keeper.call("POST", "/api/auth/sign-in", """{"username":"wise","password":"hunter2"}""")

        assertTrue(world.store.waiting().isEmpty())
        assertFalse(world.keeper.state.value.getBoolean("ended"))
        assertTrue(JSONObject(requireNotNull(world.store.answer("/api/auth/me"))).getBoolean("signed_in"))
    }

    @Test
    fun `a waiting change answered 403, 408, 429 or a redirect stays waiting`() = runBlocking {
        for (status in listOf(403, 408, 429, 308)) {
            val server = started()
            // Twice: the keeper may send what waits as soon as it wakes, ahead of this test.
            repeat(2) { server.enqueue(MockResponse.Builder().code(status).build()) }
            val world = world(server)
            world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

            world.keeper.send()

            // "Not now" keeps the change, and says nothing of a refusal.
            assertEquals("status $status", listOf("/api/decks/1/cards/3"), world.store.waiting().map { it.path })
            assertEquals("status $status", JSONObject.NULL, world.keeper.state.value.opt("refused"))
            server.close()
        }
    }

    @Test
    fun `a 403 is a refusal when nothing is held, a hold when it is, and the end when nobody is signed in`() =
        runBlocking {
            // A change the role no longer allows: the session is free, so the 403 refuses it alone.
            val refused = started()
            refused.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.target == "/api/auth/me" -> json(FREE_ME)
                    request.method == "PATCH" -> MockResponse.Builder().code(403).build()
                    else -> MockResponse.Builder().code(404).build()
                }
            }
            val world = world(refused)
            world.keeper.wait("PATCH", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)
            world.keeper.send()
            assertTrue(world.store.waiting().isEmpty())
            assertTrue(world.keeper.state.value.getString("refused").contains("The card"))
            refused.close()

            // The server holds the session: the 403 keeps the change and stops the queue.
            val held = started()
            held.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.target == "/api/auth/me" -> json(HELD_ME)
                    request.method == "PATCH" -> MockResponse.Builder().code(403).build()
                    else -> MockResponse.Builder().code(404).build()
                }
            }
            val world2 = world(held)
            world2.keeper.wait("PATCH", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)
            world2.keeper.send()
            assertEquals(listOf("/api/decks/1/cards/3"), world2.store.waiting().map { it.path })
            assertEquals(JSONObject.NULL, world2.keeper.state.value.opt("refused"))
            // The queue stops: another send asks nothing more.
            val asked = held.requestCount
            world2.keeper.send()
            assertEquals(asked, held.requestCount)
            held.close()

            // Nobody signed in: the 403 is the end of the session, as a 401 is.
            val ended = started()
            ended.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when {
                    request.target == "/api/auth/me" -> json(SIGNED_OUT_ME)
                    request.method == "PATCH" -> MockResponse.Builder().code(403).build()
                    else -> MockResponse.Builder().code(404).build()
                }
            }
            val world3 = world(ended)
            world3.keeper.wait("PATCH", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)
            world3.keeper.send()
            assertEquals(listOf("/api/decks/1/cards/3"), world3.store.waiting().map { it.path })
            assertTrue(world3.keeper.state.value.getBoolean("ended"))
            assertFalse(JSONObject(requireNotNull(world3.store.answer("/api/auth/me"))).getBoolean("signed_in"))
            ended.close()
        }

    @Test
    fun `a kept me while offline comes at once, without waiting for the server`() = runBlocking {
        val first = started()
        first.enqueue(json(SIGNED_OUT_ME))
        val world = world(first)
        assertEquals(200, world.keeper.read("/api/auth/me").status)

        // The mark goes: a read of the gone server says so.
        first.close()
        assertEquals(599, world.keeper.read("/api/health").status)
        assertFalse(world.api.reachable.value)

        // The server is up again elsewhere, but the mark still says offline: the kept answer comes
        // at once, and nothing is asked of the new server.
        val again = started()
        again.enqueue(json(FREE_ME))
        world.api.connect(again.url("/").toString().trimEnd('/'))

        val read = world.keeper.read("/api/auth/me")
        assertEquals(200, read.status)
        assertFalse(JSONObject(requireNotNull(File(read.file).readText())).getBoolean("signed_in"))
        assertEquals(0, again.requestCount)
    }

    @Test
    fun `a name chosen mid-session is the same person at the next sign in`() = runBlocking {
        val server = started()
        var signedIn = false
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.target == "/api/auth/name" ->
                    json(
                        """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":true,"id":1,"username":"newname","is_admin":false,"look":null}""",
                    )
                request.target == "/api/auth/sign-in" -> {
                    signedIn = true
                    json(
                        """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":1,"username":"newname","is_admin":false,"look":null}""",
                    )
                }
                request.target == "/api/auth/me" -> json(HELD_ME)
                request.method == "PUT" && signedIn -> MockResponse.Builder().build()
                request.method == "PUT" -> MockResponse.Builder().code(403).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val world = world(server)
        world.store.setValue("user", "oldname")
        world.store.keep("/api/decks/1", """{"name":"one"}""")
        // The name is chosen while the session still wants two factor: the queue waits.
        world.keeper.call("POST", "/api/auth/name", """{"username":"newname"}""")
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

        // The device goes by the new name, and the change waits on.
        assertEquals("newname", world.store.value("user"))
        assertEquals(listOf("/api/decks/1/cards/3"), world.store.waiting().map { it.path })

        // The next sign in, under the new name, is the same person: what waits stays and goes.
        world.keeper.call("POST", "/api/auth/sign-in", """{"username":"newname","password":"hunter2"}""")

        assertEquals("""{"name":"one"}""", world.store.answer("/api/decks/1"))
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `a hold that ends by reading who is signed in sends what waits`() = runBlocking {
        val server = started()
        var free = false
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when {
                request.target == "/api/auth/me" -> json(if (free) FREE_ME else HELD_ME)
                request.method == "PUT" && free -> MockResponse.Builder().build()
                request.method == "PUT" -> MockResponse.Builder().code(403).build()
                else -> MockResponse.Builder().code(404).build()
            }
        }
        val world = world(server)
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)
        // The server holds the session: the change waits.
        world.keeper.send()
        assertEquals(listOf("/api/decks/1/cards/3"), world.store.waiting().map { it.path })

        // The hold ends: reading who is signed in lets what waits go at once.
        free = true
        val read = world.keeper.read("/api/auth/me")
        assertEquals(200, read.status)
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `a sign-in is kept as the answer to who is signed in`() = runBlocking {
        val server = started()
        // Before the sign in, the page asks who is signed in: nobody.
        server.enqueue(
            json(
                """{"signed_in":false,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":null,"username":null,"is_admin":false,"look":null}""",
            ),
        )
        val world = world(server)
        assertEquals(200, world.keeper.read("/api/auth/me").status)

        // The sign in: its answer is kept as the answer to that question.
        server.enqueue(
            json(
                """{"signed_in":true,"needs_code":false,"must_change_password":false,"must_choose_name":false,"must_set_totp":false,"id":1,"username":"wise","is_admin":false,"look":null}""",
            ),
        )
        world.keeper.call("POST", "/api/auth/sign-in", """{"username":"wise","password":"hunter2"}""")

        server.close()

        // Away from home, the app opens on the user, not the sign-in screen.
        val read = world.keeper.read("/api/auth/me")
        assertEquals(200, read.status)
        assertTrue(JSONObject(requireNotNull(File(read.file).readText())).getBoolean("signed_in"))
    }

    @Test
    fun `a picture from the cache does not say the server is back`() = runBlocking {
        val server = started()
        val world = world(server)
        server.enqueue(
            MockResponse.Builder()
                .body("picture")
                .addHeader("Content-Type", "image/png")
                .addHeader("Cache-Control", "public, max-age=60")
                .build(),
        )
        assertEquals(200, world.keeper.read("/img/card.png").status)

        server.close()
        // The server gone, a read says so.
        assertEquals(599, world.keeper.read("/api/health").status)
        assertFalse(world.api.reachable.value)

        // The picture the cache holds comes without the network, and must not turn the mark off.
        val cached = world.keeper.read("/img/card.png")
        assertEquals(200, cached.status)
        assertEquals("picture", File(cached.file).readText())
        assertFalse(world.api.reachable.value)
    }

    @Test
    fun `the number a deck waits by is settled before the change leaves the queue`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"id":42}"""))
        server.enqueue(MockResponse.Builder().build())
        val world = world(server)
        world.keeper.wait("POST", "/api/decks", "{}", "a deck", "made offline", "deck", 5, null)
        world.keeper.wait("PUT", "/api/decks/-5/cards/1", "{}", "a card", "on the new deck", "card", 6, null)

        world.keeper.send()

        // The waiting change points at the real deck before the deck's own change is dropped, so a
        // process that ends in between still finds it pointing at the real deck.
        assertTrue(world.store.ops.indexOf("move") < world.store.ops.indexOf("sent"))
    }

    @Test
    fun `what waits for a print the server took takes the moment in its answer`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"updated_at":9}"""))
        server.enqueue(json("""{"updated_at":10}"""))
        val world = world(server)
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"sheet":{},"updated_at":5}""",
            "a print",
            "a change",
            "print",
            6,
            null,
        )

        world.keeper.send()

        val first = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertEquals(5L, first.getLong("updated_at"))
        // The second took the moment the first's answer said, before the first left the queue.
        val second = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertEquals(9L, second.getLong("updated_at"))
        assertTrue(world.store.waiting().isEmpty())
        assertTrue(world.store.ops.indexOf("body") < world.store.ops.indexOf("sent"))
    }

    @Test
    fun `a save given right after the server came back takes the moment on`() = runBlocking {
        val gone = started()
        val world = world(gone)
        gone.close()
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )

        val back = started()
        back.enqueue(json("""{"updated_at":9}"""))
        back.enqueue(json("""{"updated_at":10}"""))
        world.api.connect(back.url("/").toString().trimEnd('/'))
        val called = world.keeper.call("PATCH", "/api/prints/3", """{"slots":[],"updated_at":5}""")

        assertEquals(Called(true, 200, """{"updated_at":10}"""), called)
        assertEquals(5L, JSONObject(requireNotNull(back.takeRequest().body).utf8()).getLong("updated_at"))
        // The save went out after what waited had moved the print on, and took the moment on.
        assertEquals(9L, JSONObject(requireNotNull(back.takeRequest().body).utf8()).getLong("updated_at"))
        assertTrue(world.store.waiting().isEmpty())
    }

    @Test
    fun `a change given after the one before was sent takes the moment on`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"updated_at":9}"""))
        server.enqueue(MockResponse.Builder().build())
        val world = world(server)
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )
        world.keeper.send()

        // The page's moment is still 5; a change given now takes on the moment the answer said.
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            6,
            null,
        )
        val waiting = world.store.waiting()
        assertEquals(1, waiting.size)
        assertEquals(9L, JSONObject(requireNotNull(waiting.first().body)).getLong("updated_at"))
    }

    @Test
    fun `a moment is taken on through several the server accepted`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"updated_at":9}"""))
        server.enqueue(json("""{"updated_at":10}"""))
        server.enqueue(MockResponse.Builder().build())
        val world = world(server)
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )
        world.keeper.send()
        // 5 became 9; the change given now takes 9 on its way out.
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            6,
            null,
        )
        world.keeper.send()
        // Its answer made 9 become 10; a change carrying 5 now goes out by 10.
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            7,
            null,
        )
        val waiting = world.store.waiting()
        assertEquals(10L, JSONObject(requireNotNull(waiting.first().body)).getLong("updated_at"))
    }

    @Test
    fun `a moment this device never sent goes out as it is`() = runBlocking {
        val server = started()
        server.enqueue(json("""{"updated_at":9}"""))
        server.enqueue(MockResponse.Builder().build())
        val world = world(server)
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )
        world.keeper.send()
        assertEquals(5L, JSONObject(requireNotNull(server.takeRequest().body).utf8()).getLong("updated_at"))
        // 7 is not a moment this device sent and had accepted: it goes out as it is.
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":7}""",
            "a print",
            "a change",
            "print",
            6,
            null,
        )
        world.keeper.send()
        assertEquals(7L, JSONObject(requireNotNull(server.takeRequest().body).utf8()).getLong("updated_at"))
    }

    @Test
    fun `when a print change is refused, what waits keeps its moment and is refused too`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(409).build())
        server.enqueue(MockResponse.Builder().code(409).build())
        val world = world(server)
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"slots":[],"updated_at":5}""",
            "a print",
            "a change",
            "print",
            5,
            null,
        )
        world.keeper.wait(
            "PATCH",
            "/api/prints/3",
            """{"sheet":{},"updated_at":5}""",
            "a print",
            "a change",
            "print",
            6,
            null,
        )

        world.keeper.send()

        // Nothing was taken from an answer, so the second went with the same moment and was refused too.
        val first = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertEquals(5L, first.getLong("updated_at"))
        val second = JSONObject(requireNotNull(server.takeRequest().body).utf8())
        assertEquals(5L, second.getLong("updated_at"))
        assertTrue(world.store.waiting().isEmpty())
        assertTrue(world.keeper.state.value.getString("refused").contains("not saved"))
    }

    @Test
    fun `a refusal is kept until the page takes it`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(404).build())
        val world = world(server)
        world.keeper.wait("PUT", "/api/decks/1/cards/3", "{}", "The card", "on deck one", "card", 6, null)

        world.keeper.send()

        val words = world.keeper.state.value.getString("refused")
        assertTrue(words.contains("The card"))
        // The words are in the store, so they survive the app ending before the page takes them.
        assertEquals(words, world.store.value("refused"))

        world.keeper.takeRefused()
        // The store's copy goes with the taking, though on the keeper's own turn.
        var waited = 0
        while (world.store.value("refused") != null && waited < 5000) {
            delay(25)
            waited += 25
        }
        assertNull(world.store.value("refused"))
        assertEquals(JSONObject.NULL, world.keeper.state.value.opt("refused"))
    }

    @Test
    fun `a page that is not the app's is not shown`() = runBlocking {
        val server = started()
        // The address answers something that is not the app's page: it is not shown, and with no
        // kept page and no built-in one there is nothing to answer.
        server.enqueue(
            MockResponse.Builder().body("<html>a printer</html>").addHeader("Content-Type", "text/html").build(),
        )
        val world = world(server)
        assertEquals(599, world.keeper.read("/").status)
    }

    @Test
    fun `a redirect is no answer, with the new address in the reason`() = runBlocking {
        val server = started()
        server.enqueue(
            MockResponse.Builder().code(302).addHeader("Location", "https://moved.example/new").build(),
        )
        val world = world(server)

        val read = world.keeper.read("/api/decks")

        assertEquals(599, read.status)
        assertTrue(File(read.file).readText().contains("https://moved.example/new"))
    }

    @Test
    fun `with no server nothing is asked and nothing crashes`() = runBlocking {
        val server = started()
        val world = world(server)
        world.api.connect(null)

        // A read and a change are no answer, not a crash: every caller takes it as such.
        assertEquals(599, world.keeper.read("/api/decks").status)
        assertFalse(world.keeper.call("GET", "/api/decks", null).reached)

        // The files behind a page too: the download that was going on takes this as no answer.
        world.keeper.disconnect()
        assertEquals(404, world.keeper.read("/look.js").status)
    }

    @Test
    fun `the app opens without the server`() = runBlocking {
        val server = started()
        val world = world(server)
        // A page, the list of its files, and the two files: one under /assets/, one not.
        server.enqueue(MockResponse.Builder().body(PAGE).addHeader("Content-Type", "text/html").build())
        server.enqueue(json("""["/assets/app.js","/look.js"]"""))
        server.enqueue(
            MockResponse.Builder().body("console.log(1)").addHeader("Content-Type", "text/javascript").build(),
        )
        server.enqueue(MockResponse.Builder().body("old look").addHeader("Content-Type", "text/javascript").build())

        assertEquals(200, world.keeper.read("/").status)
        // The swap behind the page: the kept page, once all its files are here.
        val keptPage = File(temp.root, "files/web/index.html")
        var waited = 0
        while (!keptPage.isFile && waited < 5000) {
            delay(25)
            waited += 25
        }
        assertTrue(keptPage.isFile)

        // A second page that is not the app's: it is not shown, and the kept one holds.
        server.enqueue(
            MockResponse.Builder().body("<html>a printer</html>").addHeader("Content-Type", "text/html").build(),
        )
        val other = world.keeper.read("/")
        assertEquals(200, other.status)
        assertEquals(PAGE, File(other.file).readText())

        server.close()

        // With the server gone, the page and the files open from the device.
        val page = world.keeper.read("/")
        assertEquals(200, page.status)
        assertEquals(PAGE, File(page.file).readText())
        val asset = world.keeper.read("/assets/app.js")
        assertEquals(200, asset.status)
        assertEquals("console.log(1)", File(asset.file).readText())
    }

    @Test
    fun `a check that finds nothing waiting says the notice can go`() = runBlocking {
        val server = started()
        server.enqueue(json("""[]"""))
        val world = world(server)
        world.saved.cookie = "session=abc"

        val gone = world.keeper.checkNotices(Notices.PRINTS)
        assertNull(gone.words)
        assertTrue(gone.empty)

        // Something waiting: the notice stays, with its words.
        server.enqueue(json("""[{"id":7,"name":"a print","from":"Bren","waiting":true}]"""))
        val there = world.keeper.checkNotices(Notices.PRINTS)
        assertEquals(NoticeWords("Bren sent you a print", "a print"), there.words)
        assertFalse(there.empty)
    }

    @Test
    fun `files without a version in their name are renewed behind the page`() = runBlocking {
        val server = started()
        val world = world(server)
        val look = File(temp.root, "files/web/look.js")
        // The first page and its files: look.js as it was.
        server.enqueue(MockResponse.Builder().body(PAGE).addHeader("Content-Type", "text/html").build())
        server.enqueue(json("""["/look.js"]"""))
        server.enqueue(MockResponse.Builder().body("old look").addHeader("Content-Type", "text/javascript").build())
        assertEquals(200, world.keeper.read("/").status)
        var waited = 0
        while ((!look.isFile || look.readText() != "old look") && waited < 5000) {
            delay(25)
            waited += 25
        }
        assertEquals("old look", look.readText())

        // An update changes look.js behind a new page: the kept copy is renewed.
        server.enqueue(MockResponse.Builder().body(PAGE).addHeader("Content-Type", "text/html").build())
        server.enqueue(json("""["/look.js"]"""))
        server.enqueue(MockResponse.Builder().body("new look").addHeader("Content-Type", "text/javascript").build())
        assertEquals(200, world.keeper.read("/").status)
        waited = 0
        while (look.readText() != "new look" && waited < 5000) {
            delay(25)
            waited += 25
        }
        assertEquals("new look", look.readText())
    }

    @Test
    fun `a check answered 401 keeps the session`() = runBlocking {
        val server = started()
        server.enqueue(MockResponse.Builder().code(401).build())
        val world = world(server)
        world.saved.cookie = "session=abc"
        assertTrue(world.api.hasSession)

        val check = world.keeper.checkNotices(Notices.PRINTS)
        assertNull(check.words)
        // A check that could not ask says nothing about waiting: a notice already shown stays.
        assertFalse(check.empty)

        assertTrue(world.api.hasSession)
        assertEquals("session=abc", world.saved.cookie)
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
            world.keeper.checkNotices(Notices.PRINTS).words,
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
            world.keeper.checkNotices(Notices.PRINTS).words,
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
            world.keeper.checkNotices(Notices.PRINTS).words,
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

    /** The order the store was written in, for the tests that watch an order. */
    val ops = mutableListOf<String>()

    override suspend fun answer(path: String): String? = lock.withLock { answers[path] }

    override suspend fun keep(path: String, text: String) = lock.withLock {
        ops.add("keep:$path")
        answers[path] = text
    }

    override suspend fun waiting(): List<Waiting> = lock.withLock { changes.toList() }

    override suspend fun hold(change: Waiting, edits: Map<String, String?>): Long = lock.withLock {
        ops.add("hold")
        val id = nextId
        nextId += 1
        changes.add(change.copy(id = id))
        for ((path, text) in edits) {
            if (text == null) answers.remove(path) else answers[path] = text
        }
        id
    }

    override suspend fun sent(id: Long) {
        lock.withLock {
            ops.add("sent")
            changes.removeAll { it.id == id }
        }
    }

    override suspend fun moveWaiting(from: String, to: String) = lock.withLock {
        ops.add("move")
        changes.replaceAll {
            when {
                it.path == from -> it.copy(path = to)
                it.path.startsWith("$from/") -> it.copy(path = to + it.path.removePrefix(from))
                else -> it
            }
        }
    }

    override suspend fun updateBody(id: Long, body: String) = lock.withLock {
        ops.add("body")
        changes.replaceAll { if (it.id == id) it.copy(body = body) else it }
    }

    override suspend fun value(name: String): String? = lock.withLock { values[name] }

    override suspend fun setValue(name: String, text: String?) {
        lock.withLock {
            ops.add("value:$name")
            if (text == null) values.remove(name) else values[name] = text
        }
    }

    override suspend fun clearValue(name: String, text: String) = lock.withLock {
        if (values[name] == text) values.remove(name)
    }

    override suspend fun clear() = lock.withLock {
        ops.add("clear")
        answers.clear()
        changes.clear()
        values.clear()
    }
}