package app.aethertap

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The choosing of the notices, without Android. */
class NoticesTest {
    @Test
    fun `only the kinds there are can be chosen`() {
        assertEquals("games", noticeKindOf("games"))
        assertNull(noticeKindOf("other"))
        assertNull(noticeKindOf(null))
    }

    @Test
    fun `nothing waiting says nothing`() {
        assertNull(noticeWords(Notices.PRINTS, 0, 0, null))
        assertNull(noticeWords(Notices.GAMES, 0, 3, null))
        assertEquals(emptyList<Long>(), freshIds(setOf(1L, 2L), listOf(1L, 2L)))
    }

    @Test
    fun `one new print says who sent it, and the print's name under it`() {
        assertEquals(
            NoticeWords("Bren sent you a print", "Lightning Bolt"),
            noticeWords(Notices.PRINTS, 1, 1, WaitingPrint(1L, "Lightning Bolt", "Bren")),
        )
    }

    @Test
    fun `one new print without a sender says you received one`() {
        assertEquals(
            NoticeWords("You received a print", "Lightning Bolt"),
            noticeWords(Notices.PRINTS, 1, 1, WaitingPrint(1L, "Lightning Bolt", null)),
        )
    }

    @Test
    fun `several new say how many wait, counting everything waiting of the kind`() {
        assertEquals(
            NoticeWords("3 prints wait for you", null),
            noticeWords(Notices.PRINTS, 2, 3, WaitingPrint(1L, "Lightning Bolt", "Bren")),
        )
        assertEquals(
            NoticeWords("3 games wait for you", null),
            noticeWords(Notices.GAMES, 2, 3, null),
        )
    }

    @Test
    fun `one new game says to accept it or discard it`() {
        assertEquals(
            NoticeWords("A game waits for you", "Accept it to count it, or discard it"),
            noticeWords(Notices.GAMES, 1, 1, null),
        )
    }

    @Test
    fun `an id already told is not told again`() {
        assertEquals(listOf(2L), freshIds(setOf(1L), listOf(1L, 2L)))
    }

    @Test
    fun `an id that no longer waits stays no one's business`() {
        assertEquals(listOf(1L), freshIds(setOf(9L), listOf(1L)))
    }

    @Test
    fun `only the two paths may be opened`() {
        assertEquals("/decks", openPathOf("/decks"))
        assertEquals("/games", openPathOf("/games"))
        assertNull(openPathOf("/decks/5"))
        assertNull(openPathOf("/settings"))
        assertNull(openPathOf(null))
    }

    @Test
    fun `a tap of a kind opens its page`() {
        assertEquals("/decks", openPath(Notices.PRINTS))
        assertEquals("/games", openPath(Notices.GAMES))
        assertNull(openPath("other"))
    }
}