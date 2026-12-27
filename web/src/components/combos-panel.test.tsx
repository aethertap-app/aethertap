import { QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { queryClient } from '@/lib/api'
import { ComboLists } from '@/components/combos-panel'
import { stepLines, type Combo } from '@/lib/combos'
import type { CardView } from '@/lib/decks'
import { card } from '@/lib/test-fixtures'

const inDeck: Combo = {
  id: 'c1',
  cards: ['Sol Ring', 'Mox Jet'],
  missing: null,
  produces: ['Infinite mana', 'Win the game'],
  steps: 'Tap Sol Ring.\nBreak Mox Jet.\nWin.',
  prerequisites: 'Sol Ring is not countered.',
  mana: '{1}',
}

const oneAway: Combo = {
  id: 'c2',
  cards: ['Mox Jet', 'Dark Ritual'],
  missing: 'Dark Ritual',
  produces: ['Infinite mana'],
  steps: 'Add {B}.\nPass.',
  prerequisites: '',
  mana: '{B}',
}

/** Card views for the names the test combos use. */
const cards: CardView[] = [card({ name: 'Sol Ring' }), card({ name: 'Mox Jet' }), card({ name: 'Dark Ritual' })]

function render(included: Combo[], almost: Combo[], more = false) {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ComboLists included={included} almost={almost} cards={cards} onAdd={() => Promise.resolve()} more={more} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('ComboLists', () => {
  it('lists combos in the deck under "In your deck" with a count', () => {
    const html = render([inDeck], [])
    expect(html).toContain('In your deck')
    expect(html).toContain('(1)')
    expect(html).toContain('Sol Ring')
    expect(html).toContain('Mox Jet')
    expect(html).toContain('Infinite mana')
    expect(html).toContain('Win the game')
    expect(html).toContain('Produces:')
  })

  it('lists combos one card away under "One card away" with an add button', () => {
    const html = render([], [oneAway])
    expect(html).toContain('One card away')
    expect(html).toContain('Mox Jet')
    expect(html).toContain('Dark Ritual')
    expect(html).toContain('Add Dark Ritual')
  })

  it('shows card names as separated chips, not joined with +', () => {
    const html = render([inDeck], [])
    expect(html).not.toContain('Sol Ring + Mox Jet')
  })

  it('highlights the missing card on one-away combos', () => {
    const html = render([], [oneAway])
    expect(html).toContain('missing')
    expect(html).toContain('border-accent')
  })

  it('labels produces, needs, and mana on their own lines', () => {
    const html = render([inDeck], [])
    expect(html).toContain('Produces:')
    expect(html).toContain('Needs:')
    expect(html).toContain('Sol Ring')
    expect(html).toContain('is not countered.')
    expect(html).toContain('Mana:')
  })

  it('renders steps as a numbered list, split on line breaks with empty lines dropped', () => {
    const html = render([{ ...inDeck, steps: 'Tap Sol Ring.\n\nBreak Mox Jet.\n\nWin.' }], [])
    expect(html).toContain('<ol')
    expect(html).toContain('list-decimal')
    expect(html).toContain('Tap ')
    expect(html).toContain('Sol Ring')
    expect(html).toContain('Break ')
    expect(html).toContain('Mox Jet')
    expect(html).toContain('<li>Win.</li>')
    expect(html).not.toContain('<li></li>')
  })

  it('does not double-number lines that already start with a number', () => {
    const html = render([{ ...inDeck, steps: '1. Tap Sol Ring.\n2. Break Mox Jet.\n3. Win.' }], [])
    expect(html).not.toContain('1. 1.')
    expect(html).not.toContain('1. Tap Sol Ring.</li>')
    expect(html).not.toContain('2. Break Mox Jet.</li>')
    expect(html).toContain('Sol Ring')
    expect(html).toContain('Mox Jet')
    expect(html).toContain('<li>Win.</li>')
  })

  it('renders a step naming a combo card as a link', () => {
    const html = render([{ ...inDeck, steps: 'Tap Sol Ring.\nWin.' }], [])
    expect(html).toContain('<button')
    expect(html).toContain('Sol Ring')
    // The linked name sits inside the step, not the whole step becoming one link.
    expect(html).not.toContain('<li><button type="button" class="cursor-pointer text-left"><span>Tap')
  })

  it('renders mana symbols in the text as icons', () => {
    const html = render([], [oneAway])
    expect(html).toContain('/img/symbol/B.svg')
    expect(html).not.toContain('{B}')
  })

  it('shows plain-words empty states', () => {
    const html = render([], [])
    expect(html).toContain('No combos in your deck yet')
    expect(html).toContain('No combos one card away')
  })

  it('says there are more combos than shown when the answer holds more', () => {
    const html = render([inDeck], [], true)
    expect(html).toContain('There are more combos than shown here.')
  })

  it('says nothing of more when the answer holds no more', () => {
    expect(render([inDeck], [])).not.toContain('There are more combos than shown here.')
  })
})

describe('stepLines', () => {
  it('splits on line breaks, drops empty lines, strips existing numbering', () => {
    expect(stepLines('Tap.\n\nBreak.\nWin.\n')).toEqual(['Tap.', 'Break.', 'Win.'])
    expect(stepLines('1. Tap.\n2) Break.\n3 Win.')).toEqual(['Tap.', 'Break.', 'Win.'])
    expect(stepLines('')).toEqual([])
    expect(stepLines('   \n\n')).toEqual([])
  })
})
