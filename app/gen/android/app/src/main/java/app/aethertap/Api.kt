package app.aethertap

import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject

/** The server said no, in its own words. */
class ApiError(val status: Int, message: String) : Exception(message)

/** The server did not answer: no network, or it is off. */
class OutOfReach(cause: Throwable) : Exception(withReason("Could not reach the server", cause), cause)

/** The first line of the system's own words for a failure; empty when it has none. */
fun reason(error: Throwable?): String = error?.message.orEmpty().trim().lineSequence().first()

/** Plain words, then the system's own when it has any. */
fun withReason(words: String, error: Throwable): String =
    reason(error).let { if (it.isEmpty()) words else "$words: $it" }

/** The words a failure shows, from one place. */
fun errorText(error: Throwable): String = when (error) {
    is ApiError, is OutOfReach -> error.message.orEmpty()
    else -> withReason("Something went wrong", error)
}

/** What [Api] saves and reads of its own: the address it connects to, the session's cookie and where
 * the pictures cache lives. The app keeps this in a [Vault]; a test keeps it in memory. */
internal interface Saved {
    /** The last address, or null before there is one. */
    var server: String?

    /** The session's cookie, or null when no session is kept. */
    var cookie: String?

    /** Where the client's cache of pictures lives. */
    val cacheDirectory: File
}

/** A [Saved] that is a [Vault], with nothing changed of it. */
private class VaultSaved(private val vault: Vault) : Saved {
    override var server: String?
        get() = vault.server
        set(value) {
            vault.server = value
        }

    override var cookie: String?
        get() = vault.cookie
        set(value) {
            vault.cookie = value
        }

    override val cacheDirectory: File get() = vault.context.cacheDir
}

/** The server, its address and the session that opens it. One for the whole app. */
class Api internal constructor(private val saved: Saved) {
    constructor(vault: Vault) : this(VaultSaved(vault))

    /** The server's address without a trailing slash; null until the app is connected. */
    var server: String? = saved.server
        private set

    private val reach = MutableStateFlow(true)

    /** Whether the last call got an answer. The "Offline" mark follows it. */
    val reachable: StateFlow<Boolean> = reach

    private val jar = object : CookieJar {
        override fun loadForRequest(url: HttpUrl): List<Cookie> {
            val home = server?.toHttpUrlOrNull() ?: return emptyList()
            if (url.host != home.host || url.port != home.port) return emptyList()
            return saved.cookie?.let { Cookie.parse(home, it) }?.let(::listOf).orEmpty()
        }

        override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
            val home = server?.toHttpUrlOrNull() ?: return
            if (url.host != home.host || url.port != home.port) return
            cookies.lastOrNull()?.let { saved.cookie = if (it.value.isEmpty()) null else it.toString() }
        }
    }

    /** Also used by the pictures, so `/img` opens with the same session. Card pictures stay in a disk
     * cache between visits, so a picture seen once opens with the server gone. */
    val client: OkHttpClient = OkHttpClient.Builder()
        .cookieJar(jar)
        .cache(Cache(File(saved.cacheDirectory, "pictures").apply { mkdirs() }, MAX_PICTURES))
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .writeTimeout(90, TimeUnit.SECONDS)
        .followRedirects(false)
        .addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().header("X-Aethertap", "1").build())
        }
        .build()

    val hasSession: Boolean get() = server != null && saved.cookie != null

    fun connect(address: String?) {
        if (address != server) saved.cookie = null
        server = address
        saved.server = address
    }

    fun forgetSession() {
        saved.cookie = null
    }

    /** The full address of something the server serves, such as a card's picture. */
    fun url(path: String): String = server.orEmpty() + path

    /** One call; the answer as text. Throws [ApiError] or [OutOfReach]. */
    suspend fun call(method: String, path: String, body: String? = null): String =
        withContext(Dispatchers.IO) { run(open(method, path, body?.toRequestBody(JSON))).use { it.body.string() } }

    /** A file fetched to disk, such as a finished PDF. */
    suspend fun fetch(path: String, into: File) {
        withContext(Dispatchers.IO) {
            run(open("GET", path, null)).use { answer -> into.outputStream().use { answer.body.byteStream().copyTo(it) } }
        }
    }

    /** One call without any check of its answer: the caller reads the status and closes it. Throws only
     * [OutOfReach] when there is no answer at all. [cache] when set asks the client to answer from the
     * disk cache, from the cache alone, as reads do with the server gone. */
    suspend fun raw(method: String, path: String, body: String?, cache: CacheControl? = null): Response =
        withContext(Dispatchers.IO) { exec(open(method, path, body?.toRequestBody(JSON), cache)) }

    private fun open(method: String, path: String, body: RequestBody?, cache: CacheControl? = null): Request {
        // With no server there is nothing to ask; every caller takes this as no answer.
        val home = server ?: throw OutOfReach(IllegalStateException("The app has no server to ask"))
        val needsBody = method == "POST" || method == "PUT" || method == "PATCH"
        val sent = body ?: if (needsBody) ByteArray(0).toRequestBody() else null
        val built = Request.Builder().url(home + path).method(method, sent)
        if (cache != null) built.cacheControl(cache)
        return built.build()
    }

    private fun run(request: Request): Response {
        val answer = exec(request)
        if (answer.isSuccessful) return answer
        val text = answer.use { it.body.string() }
        val said = runCatching { JSONObject(text).getString("error") }.getOrNull()
        throw ApiError(answer.code, said ?: "The server returned an error: ${answer.code} ${answer.message}".trim())
    }

    private fun exec(request: Request): Response {
        val answer = try {
            client.newCall(request).execute()
        } catch (error: IOException) {
            reach.value = false
            throw OutOfReach(error)
        }
        // A redirect is no answer: the address is not this server's any more, and the page it leads
        // to must not open inside the app.
        if (answer.code in 300..399) {
            val where = answer.header("Location").orEmpty()
            answer.close()
            reach.value = false
            throw OutOfReach(
                IOException(if (where.isEmpty()) "The address now answers elsewhere" else "The address now answers at $where"),
            )
        }
        // A picture answered from the cache used no network; only a real answer says the server is
        // in reach.
        if (answer.networkResponse != null) reach.value = true
        return answer
    }

    private companion object {
        val JSON: MediaType = "application/json".toMediaType()
        val MAX_PICTURES = 600L * 1024 * 1024
    }
}