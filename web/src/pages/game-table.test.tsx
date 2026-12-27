import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ME, type Me } from '@/lib/api'
import {
  addCounter,
  advanceTurn,
  changeCounter,
  changeDamage,
  changeLife,
  changePoison,
  changeTax,
  declareDeath,
  loadGames,
  newGame,
  saveGame,
  setOut,
  setPool,
  setWatch,
  unclaimedSeats,
  type Game,
  type NewSeat,
  type SeatWho,
} from '@/lib/game'
import { CounterWindow } from '@/components/tile-windows'
import { GameTable, HistoryWindow } from '@/pages/game-table'

const seats: NewSeat[] = [
  {
    who: { kind: 'user', id: 1 } as SeatWho,
    name: 'dana',
    colour: 'slate' as const,
    art: '/img/mpc/drive-one?w=600',
    deck: { id: 7, name: 'Partner decks' },
    commanders: ['Urza, Lord High Artificer', 'Lorthos, the Tidemaker'],
  },
  {
    who: { kind: 'guest' } as SeatWho,
    name: 'Bren',
    colour: 'crimson' as const,
    art: null,
    deck: null,
    commanders: [],
  },
]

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

/** The user's id, as the stored games are kept by it. */
const dana = 1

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

/** A game past the opening's wait, as the table draws it once the play button has been tapped:
 * playing, no opening left and seat 0 holding the turn. The turn time is still kept for the
 * statistics, only no longer shown on the tile. */
const started = (game: Game): Game => ({ ...game, playing: true, opening: null, active: 0, first: 0 })

/** The table page at the device's newest stored game's address, with a Games page to land on when
 * it sends the user back. An address given stands in for it. */
function renderTable(address?: string): string {
  const client = new QueryClient()
  client.setQueryData(ME, me)
  const stored = loadGames(dana).at(-1) ?? null
  const path = address ?? (stored !== null ? `/games/table/${stored.game.id}` : '/games/table/none')
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/games/table/:id?" element={<GameTable />} />
          <Route path="/games" element={<div>Games page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the table', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('renders a panel per seat, with its name, life and tap labels', () => {
    stubStorage()
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    const html = renderTable()
    expect(html).toContain('dana')
    expect(html).toContain('Bren')
    // Both seats start at 40.
    expect((html.match(/>40</g) ?? []).length).toBe(2)
    // Each half says what it does, for the keyboard.
    expect(html).toContain('aria-label="Add one life for dana"')
    expect(html).toContain('aria-label="Take one life away from dana"')
    expect(html).toContain('aria-label="Add one life for Bren"')
    expect(html).toContain('aria-label="Take one life away from Bren"')
    // The turn pill sits on the active tile, and reads the turn, with no clock.
    expect(html).toContain('aria-label="Pass the turn, now turn 1 on dana"')
    expect(html).toContain('Pass turn 1')
    // The sword is gone: commander damage now lives in the Counters panel and its badges.
    expect(html).not.toContain('Commander damage dealt to')
    // Each tile's strip carries the Counters button.
    expect(html).toContain('aria-label="Counters for dana"')
    expect(html).toContain('aria-label="Counters for Bren"')
  })

  it('shows the seat art where there is one', () => {
    stubStorage()
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    expect(renderTable()).toContain('/img/mpc/drive-one?w=600')
  })

  it('gives each tile a Profile settings button with the name beside it', () => {
    stubStorage()
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    const html = renderTable()
    expect(html).toContain('aria-label="Player settings for dana"')
    expect(html).toContain('aria-label="Player settings for Bren"')
  })

  it('shows a badge per counter in use, counting above zero and faint at zero', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changeCounter(addCounter(addCounter(game, 1, 'poison'), 1, 'treasure'), 1, 'treasure', 3)
    game = changePoison(game, 1, 2)
    // Dana enables the tax herself: partners sit one badge each.
    game = addCounter(game, 0, 'tax')
    saveGame(dana, game)
    const html = renderTable()
    // A badge sits only where its player enabled a counter; Bren's poison counts its two.
    expect(html).toContain('aria-label="Poison for Bren, 2"')
    expect(html).not.toContain('Poison for dana')
    expect(html).toContain('aria-label="Treasure for Bren, 3"')
    expect((html.match(/>2</g) ?? []).length).toBe(1)
    expect((html.match(/>3</g) ?? []).length).toBe(1)
    expect(html).toContain('aria-label="Tax: Urza, Lord High Artificer for dana, 0"')
    expect(html).toContain('aria-label="Tax: Lorthos, the Tidemaker for dana, 0"')
  })

  it('shows one badge per mana colour switched on, and no single Mana pool badge', () => {
    stubStorage()
    // Dana switches W and G on, in that order the seat keeps them in MANA_COLORS order.
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = setPool(setPool(game, 0, 'G', true), 0, 'W', true)
    saveGame(dana, game)
    const html = renderTable()
    // Each colour on is its own badge, faint at zero, naming its colour; the old single pool badge
    // is gone.
    expect(html).toContain('aria-label="White mana for dana, 0"')
    expect(html).toContain('aria-label="Green mana for dana, 0"')
    expect(html).not.toContain('Mana pool for dana')
    // Bren switched none on, so his tile wears no mana badge.
    expect(html).not.toContain('mana for Bren')
  })

  it('shows a damage badge per commander dealt damage to, named after its commander', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changeDamage(game, 1, 0, 0, 3)
    saveGame(dana, game)
    const html = renderTable()
    // Bren received 3 from dana's first commander, so his tile wears that badge, watching or not;
    // dana received none.
    expect(html).toContain('aria-label="Urza for Bren, 3"')
    expect(html).not.toContain('Damage received from Bren')
  })

  it('shows a watched commander\u2019s damage at zero in a game of any format', () => {
    stubStorage()
    let game = started(newGame('standard', 20, 'two-facing', seats))
    game = setWatch(game, 1, 0, 1, true)
    saveGame(dana, game)
    const html = renderTable()
    expect(html).toContain('aria-label="Lorthos for Bren, 0"')
    expect(html).not.toContain('aria-label="Urza for Bren, 0"')
  })

  it('shows a disc for every commander across the table from the start of a commander game', () => {
    stubStorage()
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    const html = renderTable()
    expect(html).toContain('aria-label="Urza for Bren, 0"')
    expect(html).toContain('aria-label="Lorthos for Bren, 0"')
    expect(html).toContain('aria-label="Bren\u2019s commander for dana, 0"')
    saveGame(dana, started(newGame('standard', 20, 'two-facing', seats)))
    expect(renderTable()).not.toContain('commander for dana')
  })

  it('the counter window lists what is in use and offers the rest', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changePoison(addCounter(game, 0, 'poison'), 0, 2)
    game = setPool(game, 0, 'G', true)
    const html = renderToStaticMarkup(
      <CounterWindow
        seat={game.seats[0]!}
        seats={game.seats}
        index={0}
        palette={[]}
        format="commander"
        unseen={[]}
        rotate={0}
        hole={{ x: -999, y: -999, r: 30, w: 400, h: 300 }}
        onClose={() => {}}
        onCounter={() => {}}
      />,
    )
    expect(html).toContain('aria-label="Take one Poison away from dana"')
    expect(html).toContain('aria-label="Add one Poison for dana"')
    expect(html).not.toContain('aria-label="Add Poison for dana"')
    // At 0 the - takes the counter off the tile.
    expect(html).toContain('aria-label="Take Green mana off the tile of dana"')
    expect(html).toContain('aria-label="Add Treasure for dana"')
    expect(html).toContain('aria-label="Add White mana for dana"')
    // Commander damage stands on the tile itself.
    expect(html).not.toContain('Bren')
  })

  it('offers a tax row\u2019s X only when every tax of the seat is 0', () => {
    stubStorage()
    // Dana leads with two commanders and carries tax: the partners sit one row each.
    const game = addCounter(started(newGame('commander', 40, 'two-facing', seats)), 0, 'tax')
    const window = (g: Game) =>
      renderToStaticMarkup(
        <CounterWindow
          seat={g.seats[0]!}
          seats={g.seats}
          index={0}
          palette={[]}
          format="commander"
          unseen={[]}
          rotate={0}
          hole={{ x: -999, y: -999, r: 30, w: 400, h: 300 }}
          onClose={() => {}}
          onCounter={() => {}}
        />,
      )
    // With one partner's tax at 2, the other row at 0 stands a disabled minus: the X that would
    // take the whole tax off, and with it the other's number, is not there.
    const taxed = window(changeTax(game, 0, 0, 2))
    expect(taxed).toContain('aria-label="Take one Tax: Lorthos, the Tidemaker away from dana" disabled')
    expect(taxed).not.toContain('aria-label="Take Tax: Lorthos, the Tidemaker off the tile of dana"')
    // With every tax at 0 the X stands on both rows.
    const plain = window(game)
    expect(plain).toContain('aria-label="Take Tax: Urza, Lord High Artificer off the tile of dana"')
    expect(plain).toContain('aria-label="Take Tax: Lorthos, the Tidemaker off the tile of dana"')
  })

  it('shows the turn only on the active tile, and no clock on any', () => {
    stubStorage()
    const game = started(newGame('commander', 40, 'two-facing', seats))
    saveGame(dana, { ...game, seats: game.seats.map((s) => ({ ...s, time_ms: 760000 })) })
    const html = renderTable()
    // Seat 0 is the active one: its pill shows the turn; the kept time stays off the tile, and the
    // other tile shows no pill.
    expect(html).toContain('Pass the turn, now turn 1 on dana"')
    expect(html).toContain('Pass turn 1')
    expect(html).not.toContain('12:40')
    expect(html).not.toContain('Pass the turn, now turn 1 on Bren')
  })

  it("edges every tile in its player's colour, and lights no edge as the table opens", () => {
    stubStorage()
    const game = started(newGame('commander', 40, 'two-facing', seats))
    saveGame(dana, game)
    const html = renderTable()
    expect((html.match(/data-line="player"/g) ?? []).length).toBe(2)
    // The turn the table opened on is not a turn that starts: a reload is quiet.
    expect(html).not.toContain('data-line="light"')
    expect(html).not.toContain('line-away')
  })

  it('shows the turn pill on the active tile, naming the seat in its label whatever its name', () => {
    stubStorage()
    const long = seats.map((s, i) => (i === 0 ? { ...s, name: 'Maximiliano' } : s))
    saveGame(dana, started(newGame('commander', 40, 'two-facing', long)))
    const html = renderTable()
    // The pill reads the turn, never the name; the aria-label keeps the name whole.
    expect(html).toContain('aria-label="Pass the turn, now turn 1 on Maximiliano"')
    expect(html).not.toContain('Maximilian…')
  })
  it('keeps the turn pill on the active tile when its player went out on that turn', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = { ...game, active: 1, first: 1 }
    // Bren holds turn 1 and goes out on it: the pill stays, so the turn can still be passed from
    // the tile the dead player holds, and the tile says Dead as always.
    game = changeLife(game, 1, -50)
    game = declareDeath(game, 1)
    saveGame(dana, game)
    const html = renderTable()
    expect(html).toContain('>Dead<')
    expect(html).toContain('Pass turn 1')
    expect(html).toContain('aria-label="Pass the turn, now turn 1 on Bren"')
  })

  it('washes a tile below ten life red, and greys an out one', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changeLife(game, 0, -31)
    game = setOut(game, 1, true)
    game = { ...game, seats: game.seats.map((s, i) => (i === 1 ? { ...s, life: 4 } : s)) }
    saveGame(dana, game)
    const html = renderTable()
    // Dana is at 9 and in: the red wash, and a red edge in place of their colour. Bren is out at 4: grey.
    expect((html.match(/data-low/g) ?? []).length).toBe(1)
    expect((html.match(/data-line="low"/g) ?? []).length).toBe(1)
    expect((html.match(/data-line="dead"/g) ?? []).length).toBe(1)
    expect(html).not.toContain('data-line="player"')
  })

  it('turns every tile to read from the screen edge when the game chose a facing', () => {
    stubStorage()
    const game = started(newGame('commander', 40, 'two-facing', seats))
    saveGame(dana, game)
    // Without a facing, the top tile of the two-facing layout is turned 180.
    expect(renderTable()).toContain('rotate(180deg)')
    saveGame(dana, { ...game, facing: 0 })
    const html = renderTable()
    expect(html).toContain('rotate(0deg)')
    expect(html).not.toContain('rotate(180deg)')
    expect(html).not.toContain('rotate(90deg)')
    expect(html).not.toContain('rotate(270deg)')
  })
  it('reads an unclaimed seat by its name alone, over its life', () => {
    stubStorage()
    const game = started(newGame('commander', 40, 'two-facing', unclaimedSeats(2, ['slate', 'crimson'])))
    saveGame(dana, game)
    const html = renderTable()
    // The "Claim" word is gone: an unclaimed tile reads just "Player 1", over its life, and the
    // gear button carries the settings label.
    expect(html).toContain('>Player 1<')
    expect(html).toContain('>Player 2<')
    expect(html).not.toContain('· Claim')
    expect(html).toContain('aria-label="Player settings for Player 1"')
    expect(html).toContain('aria-label="Player settings for Player 2"')
    // The claim list sits in the Profile settings panel, which stays shut until it is asked for.
    expect(html).not.toContain('Who plays here?')
  })

  it('shows the Declare death button on a seat at 0 or below life and no one else', () => {
    stubStorage()
    // Dana is at -5 and in: her tile offers Declare death. Bren is at 40: no button for him.
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changeLife(game, 0, -45)
    saveGame(dana, game)
    const html = renderTable()
    expect(html).toContain('>-5<')
    expect(html).toContain('aria-label="Declare dana dead"')
    expect(html).toContain('>Declare death<')
    expect(html).not.toContain('aria-label="Declare Bren dead"')
  })

  it('shows no Declare death button once the seat has declared, and Revive brings it back', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = changeLife(game, 0, -45)
    game = declareDeath(game, 0)
    saveGame(dana, game)
    const html = renderTable()
    // Dana is out at -5: the Dead state with Revive, and no Declare death button left.
    expect(html).toContain('>Dead<')
    expect(html).toContain('aria-label="Bring dana back in"')
    expect(html).not.toContain('aria-label="Declare dana dead"')
    // Revive brings her back with the life as it was, the -5 included.
    const back = setOut(game, 0, false)
    expect(back.seats[0]?.out).toBe(false)
    expect(back.seats[0]?.life).toBe(-5)
  })

  it('shows a dead seat its skull, Dead and Revive, with no life number and no life buttons', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = setOut(game, 1, true)
    saveGame(dana, game)
    const html = renderTable()
    // Bren is out: his tile greys and says Dead, with a Revive that brings him back. His name
    // stays over the skull.
    expect(html).toContain('grayscale')
    expect(html).toContain('>Dead<')
    expect(html).toContain('>Bren<')
    expect(html).toContain('>Revive<')
    expect(html).toContain('aria-label="Bring Bren back in"')
    // No life number and no - and + on the dead tile; dana's stay.
    expect(html).not.toContain('aria-label="Add one life for Bren"')
    expect(html).not.toContain('aria-label="Take one life away from Bren"')
    expect(html).toContain('aria-label="Add one life for dana"')
    // The Out word is gone; the Revive button takes its place.
    expect(html).not.toContain('>Out<')
    // Revive's action brings the seat back, the life as it was.
    const back = setOut(game, 1, false)
    expect(back.seats[1]?.out).toBe(false)
    expect(back.seats[1]?.life).toBe(40)
  })

  it('shows the winner window with Save game and Back to the table when one seat is left', () => {
    stubStorage()
    let game = started(newGame('commander', 40, 'two-facing', seats))
    game = setOut(game, 1, true)
    saveGame(dana, game)
    const html = renderTable()
    // Bren is out, so dana is the one left and the table says she wins.
    expect(html).toContain('dana wins')
    expect(html).toContain('>Save game<')
    expect(html).toContain('>Back to the table<')
  })

  it('shows no winner window while more than one seat is still in', () => {
    stubStorage()
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    const html = renderTable()
    expect(html).not.toContain(' wins')
    expect(html).not.toContain('>Save game<')
    expect(html).not.toContain('>Back to the table<')
  })

  it('shows the opening\u2019s rolls while the game waits for the play button', () => {
    stubStorage()
    // A fresh game: the high roll has run, and the table waits for one tap on the play button.
    saveGame(dana, newGame('commander', 40, 'two-facing', seats))
    const html = renderTable()
    // The rolls show in place of the life: no tile shows 40, and no life buttons or halves. The
    // names stay, over the rolls.
    expect(html).not.toContain('>40<')
    expect(html).toContain('>dana<')
    expect(html).toContain('>Bren<')
    expect(html).not.toContain('aria-label="Add one life for dana"')
    expect(html).not.toContain('aria-label="Take one life away from Bren"')
    // The winner is lit with Highest, and the middle button is the play mark, naming the seat.
    expect((html.match(/>Highest</g) ?? []).length).toBe(1)
    expect((html.match(/data-line="highest"/g) ?? []).length).toBe(1)
    expect(html).toContain('Start the game, ')
    expect(html).toContain('goes first"')
    // The game menu is not there while the opening waits.
    expect(html).not.toContain('aria-label="Open the game menu"')
    // The lower strip works, so players can claim their seats first.
    expect(html).toContain('aria-label="Player settings for dana"')
    expect(html).toContain('aria-label="Counters for Bren"')
  })

  it('says why a seat is out, and nothing more than Dead for life', () => {
    stubStorage()
    saveGame(dana, changePoison(started(newGame('commander', 40, 'two-facing', seats)), 1, 10))
    expect(renderTable()).toContain('Ten poison')
    saveGame(dana, changeDamage(started(newGame('commander', 40, 'two-facing', seats)), 1, 0, 0, 21))
    expect(renderTable()).toContain('21 from dana')
  })

  it('marks the very last event and says what Undo takes back', () => {
    stubStorage()
    const window = (g: Game) => renderToStaticMarkup(<HistoryWindow game={g} onUndo={() => {}} onClose={() => {}} />)
    // A change last: its line wears the star, and the button says Undo last.
    const changed = changeLife(started(newGame('commander', 40, 'two-facing', seats)), 1, -5)
    const html = window(changed)
    expect((html.match(/glint-star/g) ?? []).length).toBe(1)
    expect(html).toContain('>Undo last<')
    // A pass last: a turn is not a line, so no line has the star, and the button says the pass.
    const turned = window(advanceTurn(changed))
    expect(turned).not.toContain('glint-star')
    expect(turned).toContain('>Undo pass turn<')
  })

  it('sends /games/table with no address to the device\u2019s working game, or to Games', () => {
    stubStorage()
    // Navigate renders nothing here; in the browser it sends the user to the stored game's
    // address at once, and to Games when there is none.
    expect(renderTable('/games/table')).toBe('')
    saveGame(dana, started(newGame('commander', 40, 'two-facing', seats)))
    expect(renderTable('/games/table')).toBe('')
  })

  it('shows the loading mark while the game at its address is being fetched', () => {
    stubStorage()
    // Nothing is stored and no effects run here, so the page stays on its loading mark.
    const html = renderTable('/games/table/unknown-game')
    expect(html).toContain('aria-label="Opening the game"')
  })
})
