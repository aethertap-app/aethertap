import { describe, expect, it } from 'vitest'

import { canLead, commanderProblems, standardProblems } from '@/lib/commander'
import { deckStats, pips, typeOf, typeSections, TYPES } from '@/lib/deck-stats'
import type { DeckCard } from '@/lib/decks'
import { card, deckCard } from '@/lib/test-fixtures'

describe('pips', () => {
  it('counts coloured symbols, hybrid as both and Phyrexian and two-or-colour as one', () => {
    expect(pips('{2}{B}{B}')).toMatchObject({ B: 2, W: 0 })
    expect(pips('{W/U}{2/R}{G/P}{C}')).toMatchObject({ W: 1, U: 1, R: 1, G: 1, C: 1, B: 0 })
    expect(pips('')).toMatchObject({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
  })
})

describe('deckStats', () => {
  const deck = [
    deckCard(
      { name: 'Venom', type_line: 'Legendary Creature', cmc: 5, mana_cost: '{3}{B}{B}', colors: ['B'] },
      1,
      'commander',
    ),
    deckCard({ name: 'Swamp', type_line: 'Basic Land \u2014 Swamp', produced_mana: ['B'] }, 30),
    deckCard({ name: "Urza's Saga", type_line: 'Enchantment Land \u2014 Urza’s Saga', produced_mana: ['C'] }),
    deckCard({ name: 'Sol Ring', cmc: 1, mana_cost: '{1}', produced_mana: ['C'], price_usd: '2.00' }),
    deckCard({
      name: 'Mox Diamond',
      cmc: 0,
      game_changer: true,
      rarity: 'mythic',
      price_usd: '600.00',
      produced_mana: ['W', 'U', 'B', 'R', 'G'],
    }),
    deckCard({ name: 'Sideboard card', cmc: 9 }, 1, 'side'),
  ]
  const s = deckStats(deck)

  it('counts boards, and plays only the commander and mainboard', () => {
    expect(s.boards).toMatchObject({ commander: 1, main: 33, side: 1 })
    expect(s.played).toBe(34)
    // The sideboard's nine drop is not on the curve.
    expect(s.curve[7]).toBe(0)
  })

  it('splits lands and spells, an Enchantment Land counting as a land', () => {
    expect(s.lands).toBe(31)
    expect(s.creatures).toBe(1)
    expect(s.otherSpells).toBe(2)
    // The type list files it under its first type, Enchantment.
    expect(typeOf(deck[2]!)).toBe('Enchantment')
  })

  it('sets mana symbols against sources', () => {
    expect(s.pips.B).toBe(2)
    expect(s.sources.B).toBe(30 + 1)
    expect(s.sources.C).toBe(2)
  })

  it('reads the bracket from Game Changers', () => {
    expect(s.gameChangers).toEqual(['Mox Diamond'])
    expect(s.bracket).toBe('3')
    expect(deckStats([deck[1]!]).bracket).toBe('1 to 2')
    const four = Array.from({ length: 4 }, (_, i) => deckCard({ name: `GC ${i}`, game_changer: true }))
    expect(deckStats(four).bracket).toBe('4 or 5')
  })

  it('lists the dearest cards with their share', () => {
    expect(s.price).toBe(602)
    expect(s.dearest[0]).toMatchObject({ name: 'Mox Diamond', price: 600 })
    expect(s.dearest[0]!.share).toBeCloseTo(600 / 602)
    expect(s.rarities.mythic).toBe(1)
  })
})

describe('typeSections', () => {
  const cards = [
    deckCard({ name: 'Krark', type_line: 'Legendary Creature' }, 1, 'commander'),
    deckCard({ name: 'Thrun', type_line: 'Legendary Creature' }, 2, 'main'),
    deckCard({ name: 'Stone Rain', type_line: 'Sorcery' }),
    deckCard({ name: 'Lightning Strike', type_line: 'Sorcery' }, 1, 'side'),
    deckCard({ name: 'Goblin', type_line: 'Token' }, 3, 'tokens'),
    deckCard({ name: 'Displace', type_line: 'Instant' }, 1, 'maybe'),
  ]

  it('lists Commander, the main deck by type, then Sideboard, Tokens and Maybeboard, empties kept', () => {
    expect(typeSections(cards).map((s) => s.title)).toEqual([
      'Commander',
      ...[...TYPES, 'Other'],
      'Sideboard',
      'Tokens',
      'Maybeboard',
    ])
  })

  it('gives each section the cards of its board, the commander never under its type', () => {
    const shown = typeSections(cards).filter((s) => s.cards.length > 0)
    expect(shown.map((s) => [s.title, s.board])).toEqual([
      ['Commander', 'commander'],
      ['Creature', 'main'],
      ['Sorcery', 'main'],
      ['Sideboard', 'side'],
      ['Tokens', 'tokens'],
      ['Maybeboard', 'maybe'],
    ])
    // The commander's card is in the Commander section only, never again under Creature.
    expect(shown.find((s) => s.title === 'Creature')?.cards.map((c) => c.card.name)).toEqual(['Thrun'])
  })
})

describe('commanderProblems', () => {
  const commander = deckCard({ name: 'Venom', type_line: 'Legendary Creature', color_identity: ['B'] }, 1, 'commander')
  const legal = (n: number) =>
    Array.from({ length: n }, (_, i) => deckCard({ name: `Black card ${i}`, color_identity: ['B'] }))

  it('passes a legal deck of 100', () => {
    expect(commanderProblems([commander, ...legal(99)])).toEqual([])
  })

  it('names each rule broken', () => {
    const problems = commanderProblems([
      commander,
      ...legal(95),
      deckCard({ name: 'Lightning Bolt', color_identity: ['R'] }),
      deckCard({ name: 'Sol Ring' }, 2),
      deckCard({ name: 'Dockside Extortionist', color_identity: [], legalities: { commander: 'banned' } }),
    ])
    expect(problems).toContain('Lightning Bolt is outside the colours')
    expect(problems).toContain('2 copies of Sol Ring')
    expect(problems).toContain('Dockside Extortionist is banned')
    expect(problems).toHaveLength(3)
  })

  it('counts cards and needs a commander', () => {
    expect(commanderProblems(legal(99))).toEqual(['99 cards, not 100', 'No commander'])
  })

  it('allows basics and cards whose text allows more', () => {
    const deck = [
      commander,
      deckCard({ name: 'Swamp', type_line: 'Basic Land \u2014 Swamp' }, 60),
      deckCard(
        {
          name: 'Relentless Rats',
          color_identity: ['B'],
          oracle_text: 'A deck can have any number of cards named Relentless Rats.',
        },
        32,
      ),
      deckCard(
        { name: 'Nazgûl', color_identity: ['B'], oracle_text: 'A deck can have up to nine cards named Nazgûl.' },
        7,
      ),
    ]
    expect(commanderProblems(deck)).toEqual([])
    const tooMany = [
      commander,
      deckCard(
        { name: 'Nazgûl', color_identity: ['B'], oracle_text: 'A deck can have up to nine cards named Nazgûl.' },
        10,
      ),
      ...legal(89),
    ]
    expect(commanderProblems(tooMany)).toEqual(['10 copies of Nazgûl'])
  })

  it('refuses a commander that may not lead', () => {
    const walker = deckCard({ name: 'Walker', type_line: 'Legendary Planeswalker', color_identity: [] }, 1, 'commander')
    expect(commanderProblems([walker, ...legal(99)])).toContain('Walker cannot be your commander')
    // A legendary Vehicle or Spacecraft leads with power and toughness, and not without them.
    const vehicle = deckCard(
      {
        name: 'Vehicle',
        type_line: 'Legendary Artifact \u2014 Vehicle',
        power: '4',
        toughness: '4',
        color_identity: [],
      },
      1,
      'commander',
    )
    expect(commanderProblems([vehicle, ...legal(99)])).not.toContain('Vehicle cannot be your commander')
    const bare = deckCard(
      { name: 'Bare', type_line: 'Legendary Artifact \u2014 Vehicle', color_identity: [] },
      1,
      'commander',
    )
    expect(commanderProblems([bare, ...legal(99)])).toContain('Bare cannot be your commander')
    // A card whose text says it can be your commander leads, and so does Grist, by name.
    const text = deckCard(
      { name: 'Texty', type_line: 'Artifact', color_identity: [], oracle_text: 'Can be your commander.' },
      1,
      'commander',
    )
    expect(commanderProblems([text, ...legal(99)])).not.toContain('Texty cannot be your commander')
    const grist = deckCard(
      { name: 'Grist, the Hunger Tide', type_line: 'Legendary Creature \u2014 Insect', color_identity: ['B', 'G'] },
      1,
      'commander',
    )
    expect(commanderProblems([grist, ...legal(99)])).not.toContain('Grist, the Hunger Tide cannot be your commander')
  })

  it('takes two commanders only as a valid pair', () => {
    const problem = 'The two commanders are not a valid pair'
    const pair = (a: DeckCard, b: DeckCard, n = 98) => commanderProblems([a, b, ...legal(n)])
    // The shapes Scryfall gives these cards: every one carries the "Partner" keyword, and the
    // kind is stated as its own oracle text line, reminder text in parentheses after it.
    const plain = (name: string) =>
      deckCard(
        {
          name,
          type_line: 'Legendary Creature',
          color_identity: ['B'],
          keywords: ['Partner'],
          oracle_text: 'Partner (You can have two commanders if both have partner.)',
        },
        1,
        'commander',
      )
    const withCard = (name: string, partner: string) =>
      deckCard(
        {
          name,
          type_line: 'Legendary Creature',
          color_identity: ['B'],
          keywords: ['Dualcast', 'Partner with', 'First strike', 'Partner'],
          oracle_text: `Partner with ${partner} (When this creature enters, target player may put ${partner} into their hand from their library, then shuffle.)`,
        },
        1,
        'commander',
      )
    const variant = (name: string, v: string, reminder = true) =>
      deckCard(
        {
          name,
          type_line: 'Legendary Creature',
          color_identity: ['B'],
          keywords: ['Partner'],
          oracle_text: reminder
            ? `Partner\u2014${v} (You can have two commanders if both have this ability.)`
            : `Partner\u2014${v}`,
        },
        1,
        'commander',
      )

    // Both plain, with the reminder text or without it.
    expect(pair(plain('A'), plain('B'))).not.toContain(problem)
    expect(
      pair(
        plain('A'),
        deckCard(
          {
            name: 'Bare',
            type_line: 'Legendary Creature',
            color_identity: ['B'],
            keywords: ['Partner'],
            oracle_text: 'Partner',
          },
          1,
          'commander',
        ),
      ),
    ).not.toContain(problem)
    // Each "Partner with" card names the other.
    expect(
      pair(
        withCard('Alisaie Leveilleur', 'Alphinaud Leveilleur'),
        withCard('Alphinaud Leveilleur', 'Alisaie Leveilleur'),
      ),
    ).not.toContain(problem)
    // Both carry the same variant, "Friends forever" among them, the reminder present or absent.
    expect(
      pair(variant('Cecily, Haunted Mage', 'Friends forever'), variant('Kasier, of the Hoard', 'Friends forever')),
    ).not.toContain(problem)
    expect(pair(variant('A', 'Survivors', false), variant('B', 'Survivors', false))).not.toContain(problem)

    // Kinds never mix, though every one carries the "Partner" keyword.
    expect(pair(plain('A'), withCard('B', 'A'))).toContain(problem)
    expect(pair(withCard('A', 'B'), variant('B', 'Survivors'))).toContain(problem)
    expect(pair(variant('A', 'Survivors'), variant('B', 'Character select'))).toContain(problem)
    expect(pair(variant('A', 'Friends forever'), plain('B'))).toContain(problem)
    // "Partner with" naming someone else, or only one side naming, does not pair.
    expect(pair(withCard('A', 'C'), withCard('B', 'D'))).toContain(problem)
    expect(pair(withCard('A', 'B'), withCard('B', 'C'))).toContain(problem)

    // "Choose a Background" with a legendary Background enchantment, in either order.
    const background = deckCard(
      { name: 'Bg', type_line: 'Legendary Enchantment \u2014 Background', color_identity: ['B'] },
      1,
      'commander',
    )
    const chooser = deckCard(
      {
        name: 'Cab',
        type_line: 'Legendary Creature',
        color_identity: ['B'],
        keywords: ['Choose a Background'],
        oracle_text: 'Choose a Background (You can have a Background as a second commander.)',
      },
      1,
      'commander',
    )
    expect(pair(chooser, background)).not.toContain(problem)
    expect(pair(background, chooser)).not.toContain(problem)
    // Doctor's companion with a legendary creature of types exactly Time Lord Doctor; a card can
    // carry "Partner with" beside it, and either pairing counts.
    const doctor = deckCard(
      { name: 'Doc', type_line: 'Legendary Creature \u2014 Time Lord Doctor', color_identity: ['B'] },
      1,
      'commander',
    )
    const companion = deckCard(
      {
        name: 'Amy Pond',
        type_line: 'Legendary Creature',
        color_identity: ['B'],
        keywords: ["Doctor's companion"],
        oracle_text:
          'Partner with X (When this creature enters, target player may put X into their hand from their library, then shuffle.)',
      },
      1,
      'commander',
    )
    expect(pair(companion, doctor)).not.toContain(problem)
    expect(pair(doctor, companion)).not.toContain(problem)
    expect(pair(companion, withCard('X', 'Amy Pond'))).not.toContain(problem)
    // Three or more is a problem whatever they are.
    expect(commanderProblems([plain('A'), plain('B'), plain('C'), ...legal(97)])).toContain('3 commanders, not 1 or 2')
  })
})

describe('canLead', () => {
  it('takes legendary creatures, Vehicles and Spacecraft with power and toughness, text, and Grist', () => {
    expect(canLead(card({ type_line: 'Legendary Creature \u2014 Elf' }))).toBe(true)
    expect(canLead(card({ type_line: 'Legendary Creature \u2014 Elf // Human' }))).toBe(true)
    expect(canLead(card({ type_line: 'Legendary Artifact \u2014 Vehicle', power: '4', toughness: '4' }))).toBe(true)
    expect(canLead(card({ type_line: 'Legendary Artifact \u2014 Vehicle' }))).toBe(false)
    expect(canLead(card({ type_line: 'Legendary Artifact \u2014 Spacecraft', power: '2', toughness: '2' }))).toBe(true)
    expect(canLead(card({ type_line: 'Legendary Planeswalker' }))).toBe(false)
    expect(canLead(card({ oracle_text: 'Can be your commander.' }))).toBe(true)
    expect(canLead(card({ name: 'Grist, the Hunger Tide', type_line: 'Legendary Creature \u2014 Insect' }))).toBe(true)
  })
})

describe('standardProblems', () => {
  const plain = (name: string) => deckCard({ name, legalities: { commander: 'legal', standard: 'legal' } })
  it('passes a legal Standard deck of 60', () => {
    expect(standardProblems(Array.from({ length: 60 }, (_, i) => plain(`Card ${i}`)))).toEqual([])
  })

  it('wants at least 60 cards and at most 15 on the side', () => {
    expect(standardProblems(Array.from({ length: 59 }, (_, i) => plain(`Card ${i}`)))).toContain(
      '59 cards, fewer than 60',
    )
    const side = Array.from({ length: 16 }, (_, i) =>
      deckCard({ name: `Side ${i}`, legalities: { standard: 'legal' } }, 1, 'side'),
    )
    const mixed = standardProblems([...Array.from({ length: 44 }, (_, i) => plain(`Main ${i}`)), ...side])
    expect(mixed).toContain('16 sideboard cards, more than 15')
    // The sideboard does not count towards the 60.
    expect(mixed).toContain('44 cards, fewer than 60')
  })

  it('takes at most 4 copies by name, with basics and a card text unlimited', () => {
    const four = Array.from({ length: 4 }, () => plain('Sol Ring'))
    expect(standardProblems([...four, ...Array.from({ length: 56 }, (_, i) => plain(`Card ${i}`))])).toEqual([])
    const five = Array.from({ length: 5 }, () => plain('Sol Ring'))
    expect(standardProblems([...five, ...Array.from({ length: 55 }, (_, i) => plain(`Card ${i}`))])).toContain(
      '5 copies of Sol Ring',
    )
    const swamp = deckCard({ name: 'Swamp', type_line: 'Basic Land \u2014 Swamp' }, 60)
    expect(standardProblems([swamp])).toEqual([])
    const rats = deckCard(
      { name: 'Relentless Rats', oracle_text: 'A deck can have any number of cards named Relentless Rats.' },
      30,
    )
    expect(standardProblems([rats])).not.toContain('30 copies of Relentless Rats')
  })

  it('says so when a card is not legal in Standard', () => {
    const banned = deckCard({ name: 'Banned', legalities: { standard: 'banned' } })
    const notLegal = deckCard({ name: 'Not legal', legalities: { standard: 'not_legal' } })
    const problems = standardProblems([banned, notLegal, ...Array.from({ length: 58 }, (_, i) => plain(`Card ${i}`))])
    expect(problems).toContain('Banned is banned')
    expect(problems).toContain('Not legal is not legal')
  })

  it('takes the commander board as a problem, and never counts the maybeboard or tokens', () => {
    const onCommander = deckCard({ name: 'Lead' }, 1, 'commander')
    expect(standardProblems([onCommander, ...Array.from({ length: 59 }, (_, i) => plain(`Card ${i}`))])).toContain(
      'Standard has no commander board',
    )
    // 60 on the main board with maybe and tokens beside: the deck still passes.
    const maybe = deckCard({ name: 'Maybe' }, 1, 'maybe')
    const token = deckCard({ name: 'Token' }, 1, 'tokens')
    expect(standardProblems([maybe, token, ...Array.from({ length: 60 }, (_, i) => plain(`Card ${i}`))])).toEqual([])
  })
})
