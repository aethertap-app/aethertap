import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'

import { CardTable, type CardRow } from '@/components/card-table'
import { card } from '@/lib/test-fixtures'

function rows(): CardRow[] {
  return [
    {
      key: 1,
      card: card({ name: 'Sol Ring', mana_cost: '{1}' }),
      quantity: { value: 4, cell: <span data-testid="stepper">4</span> },
      actions: <span data-testid="menu">Actions</span>,
      select: { on: false, toggle: () => {} },
    },
  ]
}

describe('CardTable', () => {
  it('hides the table on a phone and shows a stacked list instead, from the same rows', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CardTable rows={rows()} onOpen={() => {}} />
      </MemoryRouter>,
    )
    expect(html).toContain('max-md:hidden')
    expect(html).toContain('md:hidden')
    // The list holds the same row: quantity stepper, name, mana cost, actions and tick box.
    expect(html).toContain('data-testid="stepper"')
    expect(html).toContain('data-testid="menu"')
    expect(html).toContain('aria-label="Select Sol Ring"')
    expect(html).toContain('role="checkbox"')
    // One row feeds both views, so the name is drawn exactly twice.
    expect(html.match(/>Sol Ring</g)?.length).toBe(2)
  })

  it('leaves the tick box out of the list when rows cannot be ticked', () => {
    const list = rows().map(({ select: _select, ...r }) => r)
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CardTable rows={list} onOpen={() => {}} />
      </MemoryRouter>,
    )
    expect(html).not.toContain('role="checkbox"')
    expect(html).toContain('data-testid="menu"')
  })

  it('stands the mana cost under the name in the phone list', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CardTable rows={rows()} onOpen={() => {}} />
      </MemoryRouter>,
    )
    // The class is the only sign of the phone list: the table hides with max-md:hidden and the
    // list shows with md:hidden. Inside it the row runs name, then the mana cost, then actions.
    const list = html.slice(html.indexOf('divide-line md:hidden'))
    const name = list.indexOf('Sol Ring')
    const cost = list.indexOf('aria-label="{1}"')
    const actions = list.indexOf('data-testid="menu"')
    expect(name).toBeGreaterThan(-1)
    expect(cost).toBeGreaterThan(name)
    expect(actions).toBeGreaterThan(cost)
  })

  it('stands the type line small under the name where the table has no Type column', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CardTable rows={rows()} onOpen={() => {}} />
      </MemoryRouter>,
    )
    // The class is the only sign: the small line under the name shows where the Type column,
    // which appears from the same width, does not.
    expect(html).toContain('@3xl:hidden">Artifact</span>')
  })
})
