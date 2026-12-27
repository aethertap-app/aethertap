import { describe, expect, it } from 'vitest'

import { countCards } from '@/lib/decklist'

describe('countCards', () => {
  it('adds the quantities, one for a bare name', () => {
    expect(countCards('Commander\n1 Krenko, Mob Boss\n\nDeck\n1x Sol Ring (C19) 221\n4 Lightning Bolt\nMountain')).toBe(
      7,
    )
  })

  it('skips comments and headers', () => {
    expect(countCards('// Sideboard\n# note\nSideboard:\n2 Negate')).toBe(2)
  })

  it('counts nothing for an empty list', () => {
    expect(countCards('  \n\n')).toBe(0)
  })

  it('reads card types as headings of the main board', () => {
    // The same list the server reads in decklist.rs: the headings add no cards, the cards under
    // them do.
    expect(
      countCards('Commander (1)\n1 Krenko, Mob Boss\n\nCreatures (30)\n1 Sol Ring\n\n// Lands (36)\n1 Mountain\n'),
    ).toBe(3)
  })

  it('counts a card whose name starts with a header word', () => {
    // Only a count may follow a heading's word; these two are cards, as on the server.
    expect(countCards('Deck\nCommander Liara Portyr\nLand Tax\n')).toBe(2)
    // "Commander (1)" is still a heading.
    expect(countCards('Commander (1)\n1 Krenko, Mob Boss\n')).toBe(1)
  })

  it('skips the start of an Arena export', () => {
    expect(countCards('About\nName Krenko, Mob Boss\n\nDeck\n1 Sol Ring\n')).toBe(1)
    // A line after "About" that is not the name line is read as ever.
    expect(countCards('About\nDeck\n1 Sol Ring\n')).toBe(1)
  })

  it('counts the lines an Archidekt bracket marks', () => {
    // The bracket chooses the board on the server; every one of these lines is a card here, as
    // on the server.
    expect(
      countCards(
        '1x Krenko, Mob Boss (ddt) 52 [Commander{top}]\n1x Opt (xln) 65 [Maybeboard{noDeck}{noPrice}]\n1x Pyroblast (sta) 154 [Sideboard]\n1x Treasure Token [Tokens]\n',
      ),
    ).toBe(4)
  })
})
