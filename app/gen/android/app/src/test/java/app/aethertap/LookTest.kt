package app.aethertap

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LookTest {
    @Test
    fun `the three words are the looks`() {
        assertEquals("dark", lookOf("dark"))
        assertEquals("light", lookOf("light"))
        assertEquals("device", lookOf("device"))
    }

    @Test
    fun `any other word is no look`() {
        assertNull(lookOf("Dark"))
        assertNull(lookOf("dark mode"))
        assertNull(lookOf(""))
        assertNull(lookOf(null))
    }
}