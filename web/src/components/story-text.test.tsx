import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { StoryText } from '@/components/story-text'
import type { CardView } from '@/lib/decks'

/** A card as the search answers it: every field the type asks for; a story's links read its name
 * and its id alone. */
const cardView = (name: string): CardView => ({
  id: name.toLowerCase().replaceAll(' ', '-'),
  oracle_id: null,
  name,
  mana_cost: '',
  cmc: 0,
  type_line: 'Sorcery',
  colors: [],
  color_identity: [],
  set: 'sld',
  set_name: 'Secret Lair',
  collector_number: '1',
  rarity: 'rare',
  lang: 'en',
  layout: 'normal',
  oracle_text: '',
  flavor_name: null,
  image: null,
  back_image: null,
  legalities: null,
  price_usd: null,
  produced_mana: [],
  game_changer: false,
  artist: '',
  frame: '2015',
  frame_effects: [],
  border_color: 'black',
  full_art: false,
  edhrec_rank: null,
  released_at: '2011-01-01',
  prices: null,
  keywords: [],
  power: null,
  toughness: null,
  loyalty: null,
  reserved: false,
})

const render = (body: string, cards: Record<string, CardView> = {}, pending: string[] = []) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <StoryText body={body} cards={cards} pending={pending} />
    </MemoryRouter>,
  )

describe('a story from a feed', () => {
  it('never runs or shows raw HTML, and never links to a script', () => {
    const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[press](javascript:alert(1))')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('javascript:')
  })

  it('shows only pictures that come through Aethertap', () => {
    const html = render('![a](https://tracker.example/pixel.png)\n\n![b](/img/news/abc)')
    expect(html).not.toContain('tracker.example')
    expect(html).toContain('src="/img/news/abc"')
  })

  it('opens other sites in a new tab that learns nothing of this one', () => {
    expect(render('[there](https://example.com/)')).toContain('rel="noopener noreferrer"')
  })

  it('shows a card that is not found as its plain name', () => {
    const html = render('Play [Sol Ring](#card:Sol%20Ring).')
    expect(html).toContain('Sol Ring')
    expect(html).not.toContain('#card:')
  })

  it('lights a name up only while its card is looked up', () => {
    const body = '[Sol Ring](#card:Sol%20Ring) [Opt](#card:Opt) [Counterspell](https://edhrec.com/cards/counterspell)'
    const names = (html: string) => [...html.matchAll(/class="name-wait">([^<]*)/g)].map((m) => m[1])
    const found = { 'sol ring': cardView('Sol Ring') }
    const waiting = render(body, found, ['!"Opt" or !"counterspell"'])
    expect(names(waiting)).toEqual(['Opt', 'Counterspell'])
    // A card page is still a link while its card is looked up.
    expect(waiting).toContain('href="https://edhrec.com/cards/counterspell"')
    expect(names(render(body, found))).toEqual([])
  })

  it('shows the tapping card in a picture that is not in yet, and the name alone when it is not found', () => {
    const row = '```cards\nSol Ring\n```'
    expect(render(row, {}, ['!"Sol Ring"'])).toContain('mark-loader')
    expect(render(row)).not.toContain('mark-loader')
    expect(render(row)).toContain('Sol Ring')
  })

  it('opens a card page on Scryfall, Card Kingdom or EDHREC in the card window', () => {
    const cards: Record<string, CardView> = {
      'lightning helix': cardView('Lightning Helix'),
      'sol ring': cardView('Sol Ring'),
      counterspell: cardView('Counterspell'),
    }
    const html = render(
      '[Lightning Helix](https://scryfall.com/card/sld/243/lightning-helix) ' +
        '[Sol Ring](https://www.cardkingdom.com/mtg/c13/sol-ring) ' +
        '[Counterspell](https://edhrec.com/cards/counterspell)',
      cards,
    )
    // The card window's own button opens, not a link leaving the app.
    expect(html).toContain('<button')
    expect(html).not.toContain('scryfall.com')
    expect(html).not.toContain('cardkingdom.com')
    expect(html).not.toContain('edhrec.com')
  })

  it('keeps a card page whose card is not among the story as the link it is', () => {
    const html = render('[A card not here](https://edhrec.com/cards/nowhere-to-be-found)')
    expect(html).toContain('https://edhrec.com/cards/nowhere-to-be-found')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('offers a decklist to import and folds a long table', () => {
    const rows = Array.from({ length: 9 }, (_, i) => `| ${i} | x |`).join('\n')
    const html = render(`\`\`\`deck\nMono red\nDeck\n20 Mountain\n\`\`\`\n\n| A | B |\n|---|---|\n${rows}`)
    expect(html).toContain('Mono red')
    expect(html).toContain('20 cards')
    expect(html).toContain('Import deck')
    expect(html).toContain('Table, 9 rows')
  })
})
