package app.aethertap

import org.junit.Assert.assertEquals
import org.junit.Test

class CssPixelsTest {
    @Test
    fun `device pixels divide by the density`() {
        assertEquals(100, cssPixels(200, 2f))
    }

    @Test
    fun `a fraction of a pixel rounds up`() {
        assertEquals(37, cssPixels(100, 2.75f))
    }

    @Test
    fun `zero stays zero`() {
        assertEquals(0, cssPixels(0, 2.75f))
    }
}