import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ME, type Me } from '@/lib/api'
import { LAYOUTS, type GameFacing } from '@/lib/game'
import { LIVE_GAMES, type LiveGame } from '@/lib/live-games'
import { GameWalk, LayoutPicture } from '@/pages/game-walk'

const me: Me = {
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  must_set_totp: false,
  id: 1,
  username: 'dana',
  is_admin: true,
  must_choose_name: false,
  look: null,
}
/** A stand-in for localStorage, so the page never touches the real one. */
function stubStorage(): void {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
}
/** The screen as it renders once the lists have arrived. */
function renderScreen(hosted = 0): string {
  const client = new QueryClient()
  client.setQueryData(ME, me)
  client.setQueryData(
    LIVE_GAMES,
    Array.from(
      { length: hosted },
      (_, i) => ({ device_id: `g${i}`, is_host: true, seats: [] as LiveGame['seats'] }) as LiveGame,
    ),
  )
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GameWalk />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the New game screen', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('opens on how many are playing, with 4 picked to start', () => {
    stubStorage()
    const html = renderScreen()
    expect(html).toContain('How many are playing?')
    for (const n of [2, 3, 4, 5, 6]) {
      expect(html).toContain(`aria-label="${n} players"`)
    }
    // The format and the starting life sit on one row, Commander and 40 to start.
    expect(html).toContain('Starting life')
    expect(html).toContain('value="40"')
    expect(html).toContain('aria-label="One less life"')
    expect(html).toContain('aria-label="One more life"')
  })
  it('offers the layouts for the count as pictures you tap to start', () => {
    stubStorage()
    const html = renderScreen()
    expect(html).toContain('aria-label="Four ends, 4 players. Start the game"')
    expect(html).toContain('aria-label="Four sides, 4 players. Start the game"')
    // The layouts for another count are not offered, and the two the picker left out stay out.
    expect(html).not.toContain('Five end bottom, 5 players. Start the game')
    expect(html).not.toContain('Three sides, 3 players. Start the game')
  })
  it('starts nothing while the user has ten games in progress', () => {
    stubStorage()
    const pictures = (html: string) => html.match(/<button[^>]*Start the game"[^>]*>/g) ?? []
    expect(pictures(renderScreen(9)).some((b) => b.includes(' disabled=""'))).toBe(false)
    const html = renderScreen(10)
    expect(pictures(html).length).toBeGreaterThan(0)
    expect(pictures(html).every((b) => b.includes(' disabled=""'))).toBe(true)
  })
  it('holds the five facing buttons, each player\u2019s own edge picked to start', () => {
    stubStorage()
    const html = renderScreen()
    expect(html).toContain('aria-label="Read from each player\u2019s own edge" aria-pressed="true"')
    expect(html).toContain('aria-label="Read from the bottom edge" aria-pressed="false"')
    // The chosen facing is said in words under the row.
    expect(html).toContain('>Read from each player\u2019s own edge</p>')
    for (const edge of ['bottom', 'left', 'top', 'right']) {
      expect(html).toContain(`aria-label="Read from the ${edge} edge"`)
    }
    // The row sits above the layout pictures.
    const facing = html.indexOf('aria-label="Read from the bottom edge"')
    const picture = html.indexOf('aria-label="Four ends, 4 players. Start the game"')
    expect(facing).toBeGreaterThan(-1)
    expect(picture).toBeGreaterThan(facing)
  })
  it('keeps the layout name as the accessible name only, with no words under the picture', () => {
    stubStorage()
    const html = renderScreen()
    expect(html).toContain('aria-label="Four sides, 4 players. Start the game"')
    // The name cut off under the picture is gone.
    expect(html).not.toContain('>Four sides</span>')
  })
  it('turns every seat\u2019s number in the pictures by the chosen facing', () => {
    stubStorage()
    const layout = LAYOUTS.find((l) => l.key === 'two-facing')
    expect(layout).toBeDefined()
    if (!layout) return
    const picture = (facing: GameFacing) =>
      renderToStaticMarkup(<LayoutPicture layout={layout} facing={facing} onPick={() => {}} />)
    // On its own edge the top seat reads 180 and the bottom seat 0, as the layout turns them.
    const own = picture('own')
    expect(own).toContain('rotate(180deg)')
    expect(own).toContain('rotate(0deg)')
    // A chosen facing turns every number to read from that edge.
    const flat = picture(0)
    expect(flat).not.toContain('rotate(180deg)')
    expect((flat.match(/rotate\(0deg\)/g) ?? []).length).toBe(layout.seats.length)
    // The turn eases over 200 ms, and only where motion is welcome.
    expect(own).toContain('motion-safe:transition-transform')
    expect(own).toContain('motion-safe:duration-200')
  })
})
