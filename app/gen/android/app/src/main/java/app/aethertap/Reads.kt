package app.aethertap

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException

private const val NO_ANSWER = 599
private const val PAGE = "index.html"
private const val NEXT = "index.next.html"
private const val PAGE_CSP = "index.csp"

/** The mark every page of the interface holds: an answer without it is not this app's page. */
private const val MARKER = "name=\"aethertap-app\""

/** The kinds of file the interface is made of, for a file answered from the device. */
private val TYPES = mapOf(
    "js" to "text/javascript",
    "css" to "text/css",
    "html" to "text/html",
    "json" to "application/json",
    "webmanifest" to "application/manifest+json",
    "svg" to "image/svg+xml",
    "png" to "image/png",
    "ico" to "image/x-icon",
    "woff" to "font/woff",
    "woff2" to "font/woff2",
)

/** A path of the interface's list the device may write to: under the folder, never above it. */
internal fun safeListed(path: String): Boolean =
    path.startsWith("/") && !path.startsWith("//") && ".." !in path && '\\' !in path && path.length > 1

/**
 * The interface itself: the page and the files it is made of. They come from the server and are kept in
 * [web], so the app opens with the server out of reach; before there is a server, from the copy the app
 * was built with ([bundled], under `web/`). A new page is used offline only once all its files are here.
 */
internal class Reads(
    private val api: Api,
    private val web: File,
    private val folder: File,
    private val bundled: (String) -> InputStream?,
    private val scope: CoroutineScope,
) {
    private val syncing = AtomicBoolean(false)

    suspend fun read(path: String): Read = withContext(Dispatchers.IO) {
        val bare = path.substringBefore('?').substringBefore('#')
        val page = '.' !in bare.substringAfterLast('/')
        when {
            api.server == null -> fromBundle(if (page) "/$PAGE" else bare)
            page -> page(path)
            else -> file(bare)
        }
    }

    /** The page from the server when it answers as the app's own, else the last whole one kept,
     * else the built-in one. An answer that is not the app's page is not shown: the address may now
     * answer something else, and the screen to change the server is part of the page. */
    private suspend fun page(path: String): Read {
        if (api.reachable.value) {
            try {
                api.raw("GET", path, null).use { answer ->
                    val text = if (answer.code == 200) answer.body.string() else null
                    if (text != null && MARKER in text) {
                        val csp = answer.header("Content-Security-Policy").orEmpty()
                        web.mkdirs()
                        File(web, NEXT).writeText(text)
                        File(web, PAGE_CSP).writeText(csp)
                        follow()
                        return Read(200, "text/html", temp(text.toByteArray()), csp)
                    }
                }
            } catch (_: OutOfReach) {
                // The kept page below.
            }
        }
        val kept = File(web, PAGE)
        if (!kept.isFile) return fromBundle("/$PAGE")
        val csp = File(web, PAGE_CSP).takeIf(File::isFile)?.readText().orEmpty()
        return Read(200, "text/html", temp(kept.readBytes()), csp)
    }

    /** A file of the interface: kept on the device, from the server, or the built-in copy. A file under
     * `/assets/` never changes under its name, so a kept one is answered without asking. */
    private suspend fun file(path: String): Read {
        val kept = File(web, path.removePrefix("/"))
        if (kept.isFile && (path.startsWith("/assets/") || !api.reachable.value)) return keptFile(kept)
        if (api.reachable.value) {
            try {
                api.raw("GET", path, null).use { answer ->
                    if (answer.code == 200) {
                        return Read(200, answer.header("Content-Type").orEmpty(), temp(answer.body.bytes()), "")
                    }
                }
            } catch (_: OutOfReach) {
                // The kept or built-in copy below.
            }
        }
        if (kept.isFile) return keptFile(kept)
        return fromBundle(path)
    }

    private fun keptFile(file: File) = Read(200, typeOf(file.name), file.path, "")

    private fun fromBundle(path: String): Read {
        val stream = if (safeListed(path)) bundled("web$path") else null
        stream ?: return Read(if (api.server == null) 404 else NO_ANSWER, "", "", "")
        return Read(200, typeOf(path), temp(stream.use(InputStream::readBytes)), "")
    }

    private fun typeOf(name: String) = TYPES[name.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"

    private fun temp(bytes: ByteArray): String {
        if (bytes.isEmpty()) return ""
        val out = File.createTempFile("read", null, folder)
        out.writeBytes(bytes)
        return out.path
    }

    /** Behind a page fresh from the server: every file it is made of, then it becomes the kept page. */
    private fun follow() {
        if (!syncing.compareAndSet(false, true)) return
        scope.launch {
            try {
                val list = JSONArray(api.call("GET", "/app-files.json"))
                val paths = (0 until list.length()).map(list::getString).filter(::safeListed)
                for (path in paths) {
                    val target = File(web, path.removePrefix("/"))
                    // Files under /assets/ never change under their name; the others are renewed
                    // behind every page, so an update that changes them is kept too.
                    if (target.isFile && path.startsWith("/assets/")) continue
                    target.parentFile?.mkdirs()
                    val part = File(target.path + ".part")
                    api.fetch(path, part)
                    if (!part.renameTo(target)) throw IOException("could not keep $path")
                }
                File(web, NEXT).takeIf(File::isFile)?.renameTo(File(web, PAGE))
                // Older builds' files go once the new set is whole.
                val wanted = paths.map { it.removePrefix("/") }.toSet()
                File(web, "assets").listFiles()?.forEach { if ("assets/${it.name}" !in wanted) it.delete() }
            } catch (_: OutOfReach) {
                // Tried again behind the next page.
            } catch (_: ApiError) {
                // A server without the list: the page stays fresh-only.
            } catch (_: JSONException) {
                // The same.
            } catch (_: IOException) {
                // The same.
            } finally {
                syncing.set(false)
            }
        }
    }

    /** Everything kept of another server's interface. */
    fun forget() {
        web.deleteRecursively()
    }
}
