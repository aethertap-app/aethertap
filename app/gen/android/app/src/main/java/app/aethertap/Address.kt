package app.aethertap

import java.net.URI
import java.net.URISyntaxException

/** An address as typed, `aethertap.home:8380` too, as `http(s)://host:port`; null when it is none.
 * Without `http(s)://` a name on the home network or with a port is plain http, the rest https. */
fun cleanServer(typed: String): String? {
    val text = typed.trim().trimEnd('/')
    if (text.isEmpty() || text.endsWith(":") || text.any(Char::isWhitespace)) return null
    val full = when {
        text.startsWith("http://") || text.startsWith("https://") -> text
        "://" in text -> return null
        ":" in text || "." !in text || text.endsWith(".home") || text.endsWith(".local") -> "http://$text"
        text.all { it.isDigit() || it == '.' } -> "http://$text"
        else -> "https://$text"
    }
    // java.net rather than Android's Uri, so the tests run on the JVM.
    val uri = try {
        URI(full)
    } catch (_: URISyntaxException) {
        return null
    }
    val host = uri.host?.takeIf(String::isNotBlank) ?: return null
    return "${uri.scheme}://$host" + if (uri.port > 0) ":${uri.port}" else ""
}