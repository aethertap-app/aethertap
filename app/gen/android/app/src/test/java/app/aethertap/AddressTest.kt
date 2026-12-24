package app.aethertap

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddressTest {
    @Test
    fun `a home name with a port stays http`() {
        assertEquals("http://aethertap.home:8380", cleanServer("aethertap.home:8380"))
    }

    @Test
    fun `a name with a port but no home mark is http`() {
        assertEquals("http://aethertap:8380", cleanServer("aethertap:8380"))
    }

    @Test
    fun `a home name with no port is http`() {
        assertEquals("http://aethertap.home", cleanServer("aethertap.home"))
    }

    @Test
    fun `a local name is http`() {
        assertEquals("http://aethertap.local", cleanServer("aethertap.local"))
    }

    @Test
    fun `a bare number stays http`() {
        assertEquals("http://aethertap", cleanServer("aethertap"))
    }

    @Test
    fun `a bare address is http`() {
        assertEquals("http://192.168.1.20", cleanServer("192.168.1.20"))
    }

    @Test
    fun `a plain name with no mark is https`() {
        assertEquals("https://aethertap.example.com", cleanServer("aethertap.example.com"))
    }

    @Test
    fun `a full address loses its path and slash`() {
        assertEquals("http://aethertap.home:8380", cleanServer("http://aethertap.home:8380/start/"))
    }

    @Test
    fun `a full https address stays as it is`() {
        assertEquals("https://aethertap.example.com", cleanServer("https://aethertap.example.com"))
    }

    @Test
    fun `a full address keeps a port`() {
        assertEquals("https://aethertap.example.com:8443", cleanServer("https://aethertap.example.com:8443"))
    }

    @Test
    fun `spaces around are cut`() {
        assertEquals("http://aethertap.home:8380", cleanServer("  aethertap.home:8380  "))
    }

    @Test
    fun `empty text is none`() {
        assertNull(cleanServer(""))
    }

    @Test
    fun `a space inside is none`() {
        assertNull(cleanServer("aethertap .home"))
    }

    @Test
    fun `another scheme is none`() {
        assertNull(cleanServer("ftp://aethertap.home"))
    }

    @Test
    fun `an address with no host is none`() {
        assertNull(cleanServer("http://"))
    }
}