import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api'
import {
  LAYOUTS,
  addCounter,
  advanceTurn,
  changeCounter,
  changeDamage,
  changeLife,
  changeMana,
  changePoison,
  changeTax,
  claimSeat,
  clearGame,
  commanderText,
  declareDeath,
  lendersOf,
  emptyAreas,
  emptyMana,
  facingRotate,
  finishedGame,
  forfeit,
  keepGame,
  layoutsFor,
  loadGame,
  loadGames,
  loadStored,
  loadUnsent,
  markSent,
  migrateStored,
  newGame,
  pauseTurn,
  pickDistinctColours,
  pushUnsent,
  readGame,
  removeCounter,
  resumeTurn,
  saveGame,
  saveUnsent,
  sendWaiting,
  setLife,
  setMarker,
  setOut,
  setPool,
  setWatch,
  startGame,
  startingLife,
  takeGame,
  transposeLayout,
  undoLast,
  unclaimSeat,
  unclaimedSeats,
  waitsForRetry,
  winnerSeat,
  withoutGame,
  writerId,
  type Game,
  type GameDeck,
  type Layout,
  type NewSeat,
  type SeatClaim,
  newId,
} from '@/lib/game'
import { PLAYER_COLOURS } from '@/lib/players'

/** A stand-in for localStorage, so the storage tests never touch the real one. */
function stubStorage(): Map<string, string> {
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
  return store
}

/** The user's id, as the stored games are kept by it. */
const dana = 1

const seat = (_id: number, name: string, commanders: string[] = []): NewSeat => ({
  who: { kind: 'guest' },
  name,
  colour: 'slate',
  art: null,
  deck: null,
  commanders,
})

/** A game as the turn tests build it: a game past the opening's wait, seat 0 holding the turn. */
const aGame = (): Game => {
  const game = newGame(
    'commander',
    40,
    'four-ends',
    [seat(1, 'Bren'), seat(2, 'Tavy'), seat(3, 'Gus'), seat(4, 'Ilsa')],
    1_764_000_000_000,
  )
  return { ...game, active: 0, first: 0, playing: true, opening: null }
}

afterEach(() => vi.unstubAllGlobals())

describe('startingLife', () => {
  it('is 40 for commander and 20 for standard and none', () => {
    expect(startingLife('commander')).toBe(40)
    expect(startingLife('standard')).toBe(20)
    expect(startingLife('none')).toBe(20)
  })
})

describe('newGame', () => {
  it('builds a game with a random id, the format, the life, the layout, the turn and the seats', () => {
    const game = newGame(
      'commander',
      40,
      'four-ends',
      [seat(1, 'Bren'), seat(2, 'Tavy'), seat(3, 'Gus'), seat(4, 'Ilsa')],
      1_764_000_000_000,
    )
    expect(typeof game.id).toBe('string')
    expect(game.id.length).toBeGreaterThan(0)
    expect(game.format).toBe('commander')
    expect(game.starting_life).toBe(40)
    expect(game.layout).toBe('four-ends')
    expect(game.started_at).toBe(1_764_000_000_000)
    expect(game.turn).toBe(1)
    expect(game.seats.map((s) => s.name)).toEqual(['Bren', 'Tavy', 'Gus', 'Ilsa'])
    expect(game.history).toEqual([])
    // Every seat starts at the starting life, with every counter fresh, and keeps who it is.
    for (const s of game.seats) {
      expect(s.life).toBe(40)
      expect(s.who?.kind).toBe('guest')
      expect(s.poison).toBe(0)
      expect(s.tax).toEqual([])
      expect(s.out).toBe(false)
      expect(s.out_by).toBeNull()
      expect(s.mana).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
      expect(s.pool).toEqual([])
      expect(s.watch).toEqual([])
      expect(s.damage).toEqual([])
    }
    // The opening high roll has run at once: its rolls wait in `opening`, one per seat, and the
    // game waits for the play button.
    expect(game.playing).toBe(false)
    expect(game.opening?.rolls).toHaveLength(4)
    for (const r of game.opening?.rolls ?? []) {
      expect(r).toBeGreaterThanOrEqual(1)
      expect(r).toBeLessThanOrEqual(20)
    }
    // The winner is the seat that starts, and the seat the turn counts round to.
    expect(game.active).toBe(game.opening?.winner)
    expect(game.first).toBe(game.opening?.winner)
    expect(game.monarch).toBeNull()
    expect(game.initiative).toBeNull()
  })

  it('gives each commander its own tax counter', () => {
    const game = newGame('commander', 40, 'four-ends', [seat(1, 'Bren', ['Kozilek', 'Emrakul']), seat(2, 'Tavy')])
    expect(game.seats[0]?.tax).toEqual([0, 0])
    expect(game.seats[1]?.tax).toEqual([])
  })

  it('makes a different id each time', () => {
    expect(aGame().id).not.toBe(aGame().id)
  })
})

describe('startGame', () => {
  it('starts the game: playing, no opening, the clock on turn 1 with the winner', () => {
    const game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren'), seat(2, 'Tavy')])
    const winner = game.opening?.winner ?? 0
    const started = startGame(game, 1_764_000_900_000)
    expect(started.playing).toBe(true)
    expect(started.opening).toBeNull()
    expect(started.started_at).toBe(1_764_000_900_000)
    expect(started.turn_since).toBe(1_764_000_900_000)
    expect(started.turn).toBe(1)
    expect(started.active).toBe(winner)
    expect(started.first).toBe(winner)
    // The seats stay as they were, claimed or not, and the game given is never touched.
    expect(started.seats).toBe(game.seats)
    expect(game.playing).toBe(false)
    expect(game.opening).toEqual(game.opening)
  })

  it('does nothing to a game already playing', () => {
    const game = aGame()
    expect(startGame(game, 1_764_000_900_000)).toBe(game)
  })
})

describe('changeLife', () => {
  it('returns a new game with the seat changed and the rest as they were', () => {
    const game = aGame()
    const next = changeLife(game, 1, -5)
    expect(next).not.toBe(game)
    expect(next.seats).not.toBe(game.seats)
    expect(next.seats[1]?.life).toBe(35)
    expect(next.seats[0]?.life).toBe(40)
    // The game given is never touched.
    expect(game.seats[1]?.life).toBe(40)
    expect(game.seats[0]?.life).toBe(40)
  })

  it('never goes below -999 or above 999', () => {
    const game = aGame()
    expect(changeLife(game, 0, -5000).seats[0]?.life).toBe(-999)
    expect(changeLife(game, 0, 5000).seats[0]?.life).toBe(999)
    // From the edges, further change holds the edge.
    expect(changeLife(changeLife(game, 0, -5000), 0, -1).seats[0]?.life).toBe(-999)
    expect(changeLife(changeLife(game, 0, 5000), 0, 1).seats[0]?.life).toBe(999)
  })
})

describe('setLife', () => {
  it('sets the life to the typed value as one life change in the history', () => {
    const game = aGame()
    const next = setLife(game, 1, 7)
    expect(next).not.toBe(game)
    expect(next.seats[1]?.life).toBe(7)
    expect(game.seats[1]?.life).toBe(40)
    expect(next.history).toHaveLength(1)
    expect(next.history[0]).toMatchObject({ seat: 1, what: 'life', delta: -33 })
    // A typed value is never merged into a running change, however close it comes.
    const merged = setLife(changeLife(game, 1, -1), 1, 7)
    expect(merged.history).toHaveLength(2)
    expect(merged.history[1]).toMatchObject({ what: 'life', delta: -32 })
  })
  it('leaves the game as it is when the value changes nothing or the seat is no seat', () => {
    const game = aGame()
    expect(setLife(game, 1, 40)).toBe(game)
    expect(setLife(game, 9, 7)).toBe(game)
  })
  it('never goes below -999 or above 999, and no life alone ends a seat', () => {
    const game = aGame()
    expect(setLife(game, 0, 5000).seats[0]?.life).toBe(999)
    // Life at 0 and below keeps the seat in: only poison, commander damage and the player's own
    // Declare death put it out.
    const zero = setLife(game, 0, 0)
    expect(zero.seats[0]?.life).toBe(0)
    expect(zero.seats[0]?.out).toBe(false)
    expect(zero.seats[0]?.out_by).toBeNull()
    const under = setLife(game, 0, -5)
    expect(under.seats[0]?.life).toBe(-5)
    expect(under.seats[0]?.out).toBe(false)
  })
})

describe('the counters', () => {
  it('keeps a life change as a history event, and taps in one running change as one event', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    const once = changeLife(game, 1, -5, t0)
    expect(once.history).toEqual([{ at: t0, turn: 1, seat: 1, what: 'life', delta: -5 }])
    // The next tap inside the 1.5 s window adds to the same event; one past it is a new event.
    const twice = changeLife(once, 1, -2, t0 + 1000)
    expect(twice.history).toEqual([{ at: t0 + 1000, turn: 1, seat: 1, what: 'life', delta: -7 }])
    const thrice = changeLife(twice, 1, 1, t0 + 3000)
    expect(thrice.history).toHaveLength(2)
    expect(thrice.history[1]).toEqual({ at: t0 + 3000, turn: 1, seat: 1, what: 'life', delta: 1 })
    // A tap for another seat is its own event, however close.
    const other = changeLife(thrice, 2, -1, t0 + 3100)
    expect(other.history).toHaveLength(3)
    expect(other.history[2]?.seat).toBe(2)
  })

  it('lets life go to 0 and below and keeps the seat in until its player declares death', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    // Life at 0 and below no longer ends the seat on its own.
    const zero = changeLife(game, 1, -40, t0)
    expect(zero.seats[1]?.life).toBe(0)
    expect(zero.seats[1]?.out).toBe(false)
    const under = changeLife(zero, 1, -3, t0 + 5000)
    expect(under.seats[1]?.life).toBe(-3)
    expect(under.seats[1]?.out).toBe(false)
    // Declare death puts it out: out by life, and one out event of its own after the life changes.
    const dead = declareDeath(under, 1, t0 + 6000)
    expect(dead.seats[1]?.life).toBe(-3)
    expect(dead.seats[1]?.out).toBe(true)
    expect(dead.seats[1]?.out_by).toBe('life')
    expect(dead.history.map((e) => e.what)).toEqual(['life', 'life', 'out'])
    expect(dead.history[2]).toMatchObject({ seat: 1, what: 'out', delta: 1 })
    // It refuses on a seat already out, and on one with life above 0.
    expect(declareDeath(dead, 1, t0 + 7000)).toBe(dead)
    expect(declareDeath(under, 0, t0 + 7000)).toBe(under)
    // A mistaken declaration is one tap on Revive away, and Undo last takes it back too.
    const back = setOut(dead, 1, false, t0 + 8000)
    expect(back.seats[1]?.out).toBe(false)
    expect(back.seats[1]?.life).toBe(-3)
    expect(undoLast(dead).seats[1]?.out).toBe(false)
    // Life back above 0 changes nothing on its own while it stays out.
    const raised = changeLife(back, 1, 10, t0 + 9000)
    expect(raised.seats[1]?.life).toBe(7)
    expect(raised.seats[1]?.out).toBe(false)
  })

  it('keeps a revived seat in until the rules end it again', () => {
    const t0 = 1_764_000_000_000
    const poisoned = changePoison(aGame(), 1, 10, t0)
    expect(poisoned.seats[1]?.out).toBe(true)
    const back = setOut(poisoned, 1, false, t0 + 1000)
    // Life, damage from a commander and one poison less leave it in; one more poison does not.
    expect(changeLife(back, 1, -1, t0 + 2000).seats[1]?.out).toBe(false)
    expect(changeDamage(back, 1, 0, 0, 1, t0 + 2000).seats[1]?.out).toBe(false)
    expect(changePoison(back, 1, -1, t0 + 2000).seats[1]?.out).toBe(false)
    expect(changePoison(back, 1, 1, t0 + 2000).seats[1]).toMatchObject({ out: true, out_by: 'poison' })
  })

  it('shows the tens of a held press as one growing change', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    // A hold repeats its ten every half second, inside the merge window of a running change:
    // one event grows from -10 to -20 to -30, and the life settles at 10.
    const one = changeLife(game, 1, -10, t0)
    const two = changeLife(one, 1, -10, t0 + 500)
    const three = changeLife(two, 1, -10, t0 + 1000)
    expect(three.history).toHaveLength(1)
    expect(three.history[0]).toMatchObject({ what: 'life', delta: -30 })
    expect(three.seats[1]?.life).toBe(10)
  })

  it('never goes below 0 poison, and marks out at 10', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    const one = changePoison(game, 1, 1, t0)
    expect(one.seats[1]?.poison).toBe(1)
    expect(one.history[0]).toMatchObject({ seat: 1, what: 'poison', delta: 1 })
    // Below zero holds at zero.
    const zero = changePoison(one, 1, -5, t0 + 10)
    expect(zero.seats[1]?.poison).toBe(0)
    expect(zero.history).toHaveLength(2)
    // A change that applies nothing is no event.
    expect(changePoison(zero, 1, -5, t0 + 20)).toBe(zero)
    let ten = game
    for (let i = 0; i < 10; i++) ten = changePoison(ten, 1, 1, t0 + i)
    expect(ten.seats[1]?.poison).toBe(10)
    expect(ten.seats[1]?.out).toBe(true)
  })

  it('counts the tax per commander, in the steps the drawer gives, never below 0', () => {
    const game = newGame('commander', 40, 'four-ends', [seat(1, 'Bren', ['Kozilek', 'Emrakul'])])
    const t0 = 1_764_000_000_000
    const two = changeTax(game, 0, 1, 2, t0)
    expect(two.seats[0]?.tax).toEqual([0, 2])
    expect(two.history[0]).toMatchObject({ seat: 0, what: 'tax', delta: 2, commander: 1 })
    const four = changeTax(two, 0, 1, 2, t0 + 10)
    expect(four.seats[0]?.tax).toEqual([0, 4])
    const held = changeTax(four, 0, 1, -10, t0 + 20)
    expect(held.seats[0]?.tax).toEqual([0, 0])
    expect(held.history[held.history.length - 1]).toMatchObject({ what: 'tax', delta: -4 })
  })

  it('counts commander damage apart from each commander, and takes the life away too', () => {
    const game = newGame('commander', 40, 'two-facing', [
      seat(1, 'Bren', ['Kozilek']),
      seat(2, 'Tavy', ['Emrakul', 'Kozilek']),
    ])
    const t0 = 1_764_000_000_000
    const hit = changeDamage(game, 0, 1, 1, 3, t0)
    // One row per dealing seat; the row of a seat that dealt nothing stays empty.
    expect(hit.seats[0]?.damage).toEqual([[], [0, 3]])
    expect(hit.seats[0]?.life).toBe(37)
    expect(hit.history[0]).toMatchObject({ seat: 0, what: 'damage', delta: 3, from: 1, commander: 1 })
    // The partner's own Kozilek is another counter.
    const both = changeDamage(hit, 0, 1, 0, 2, t0 + 10)
    expect(both.seats[0]?.damage).toEqual([[], [2, 3]])
    // Damage never goes below 0.
    const held = changeDamage(both, 0, 1, 0, -5, t0 + 20)
    expect(held.seats[0]?.damage).toEqual([[], [0, 3]])
    // A change that applies nothing is no event.
    expect(changeDamage(held, 0, 1, 0, -5, t0 + 30)).toBe(held)
  })

  it('marks out at 21 commander damage from one commander', () => {
    const game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren', ['Kozilek']), seat(2, 'Tavy')])
    const t0 = 1_764_000_000_000
    let hit = game
    for (let i = 0; i < 21; i++) hit = changeDamage(hit, 0, 1, 0, 1, t0 + i)
    expect(hit.seats[0]?.damage).toEqual([[], [21]])
    // 21 damage also took 21 life down, but the damage alone is what puts the seat out; the
    // life does not.
    expect(hit.seats[0]?.life).toBe(19)
    expect(hit.seats[0]?.out).toBe(true)
    expect(hit.history[hit.history.length - 1]).toMatchObject({ what: 'out', delta: 1 })
  })

  it('keeps commander damage taps in one running change as one event, and undo still exact', () => {
    const game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren', ['Kozilek']), seat(2, 'Tavy')])
    const t0 = 1_764_000_000_000
    const one = changeDamage(game, 0, 1, 0, 3, t0)
    // The next tap from the same commander to the same seat inside the window adds to the event.
    const two = changeDamage(one, 0, 1, 0, 2, t0 + 1000)
    expect(two.seats[0]?.damage).toEqual([[], [5]])
    expect(two.history).toEqual([{ at: t0 + 1000, turn: 1, seat: 0, what: 'damage', delta: 5, from: 1, commander: 0 }])
    // One past the window is a new event.
    const three = changeDamage(two, 0, 1, 0, 1, t0 + 3000)
    expect(three.history).toHaveLength(2)
    expect(three.history[1]).toEqual({
      at: t0 + 3000,
      turn: 1,
      seat: 0,
      what: 'damage',
      delta: 1,
      from: 1,
      commander: 0,
    })
    // Another commander is its own event, however close.
    const partner = changeDamage(three, 0, 1, 1, 4, t0 + 3100)
    expect(partner.history).toHaveLength(3)
    expect(partner.history[2]?.commander).toBe(1)
    // Undo reverses the merged event exactly: the damage and the life it took go back.
    const undone = undoLast(partner)
    expect(undone.seats[0]?.damage).toEqual([[], [6, 0]])
    expect(undone.seats[0]?.life).toBe(34)
    expect(undone.history).toHaveLength(2)
  })

  it('keeps the mana pool per seat, and the history empty of it', () => {
    const game = aGame()
    const added = changeMana(game, 1, 'W', 2)
    expect(added.seats[1]?.mana.W).toBe(2)
    expect(added.history).toHaveLength(0)
    const blue = changeMana(added, 1, 'U', 1)
    expect(blue.seats[1]?.mana).toEqual({ W: 2, U: 1, B: 0, R: 0, G: 0, C: 0 })
    // Never below 0.
    const held = changeMana(blue, 1, 'U', -5)
    expect(held.seats[1]?.mana.U).toBe(0)
    const emptied = emptyMana(held, 1)
    expect(emptied.seats[1]?.mana).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
    expect(emptied.seats[0]?.mana).toEqual(held.seats[0]?.mana)
    expect(emptied.history).toHaveLength(0)
  })

  it('switches each mana colour on and off per colour, off zeroing only that colour, and is not history', () => {
    const game = aGame()
    expect(game.seats[0]?.pool).toEqual([])
    // On adds the colour, kept in MANA_COLORS order: W before G before C.
    const wg = setPool(setPool(game, 0, 'G', true), 0, 'C', true)
    const next = setPool(wg, 0, 'W', true)
    expect(next.seats[0]?.pool).toEqual(['W', 'G', 'C'])
    // The switch does not touch mana.
    expect(next.seats[0]?.mana).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
    // Off removes the colour and sets only that colour's mana to 0, leaving the others.
    const mana = changeMana(changeMana(next, 0, 'W', 3), 0, 'G', 5)
    const off = setPool(mana, 0, 'G', false)
    expect(off.seats[0]?.pool).toEqual(['W', 'C'])
    expect(off.seats[0]?.mana.W).toBe(3)
    expect(off.seats[0]?.mana.G).toBe(0)
    // The game given is never touched, and the switch is not history, as the mana changes are not.
    expect(game.seats[0]?.pool).toEqual([])
    expect(next.seats[0]?.pool).toEqual(['W', 'G', 'C'])
    expect(off.history).toEqual(next.history)
    // Turning a colour on that is already on, or off one already off, returns the same game.
    expect(setPool(mana, 0, 'W', true)).toBe(mana)
    expect(setPool(mana, 0, 'B', false)).toBe(mana)
  })

  it('switches watching a commander\u2019s damage on and off, off above 0 giving the life back', () => {
    const game = aGame()
    expect(game.seats[0]?.watch).toEqual([])
    // On adds the key, `${from}-${commander}`, and changes nothing else.
    const on = setWatch(game, 0, 1, 0, true)
    expect(on.seats[0]?.watch).toEqual(['1-0'])
    expect(on.seats[0]?.life).toBe(40)
    expect(on.seats[0]?.damage).toEqual(game.seats[0]?.damage)
    expect(on.history).toEqual(game.history)
    // Off at zero only removes the key.
    const off = setWatch(on, 0, 1, 0, false)
    expect(off.seats[0]?.watch).toEqual([])
    expect(off.seats[0]?.life).toBe(40)
    // Above zero, off steps the damage back through changeDamage and gives the life back, as a
    // stepped-down damage does; the game given is never touched.
    const hurt = changeDamage(game, 0, 1, 0, 4)
    expect(hurt.seats[0]?.life).toBe(36)
    const watched = setWatch(hurt, 0, 1, 0, true)
    const back = setWatch(watched, 0, 1, 0, false)
    expect(back.seats[0]?.watch).toEqual([])
    expect(back.seats[0]?.damage).toEqual([[], [0]])
    expect(back.seats[0]?.life).toBe(40)
    expect(watched.seats[0]?.watch).toEqual(['1-0'])
    // When nothing changes the game comes back as it is.
    expect(setWatch(game, 0, 1, 0, false)).toBe(game)
    expect(setWatch(watched, 0, 1, 0, true)).toBe(watched)
  })

  it('reads facingRotate as the chosen facing, or the seat\u2019s own turn', () => {
    expect(facingRotate('own', 180)).toBe(180)
    expect(facingRotate(undefined, 90)).toBe(90)
    expect(facingRotate(0, 180)).toBe(0)
    expect(facingRotate(270, 0)).toBe(270)
  })

  it('sets Out only when it changes, with an event of its own', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    expect(setOut(game, 1, false, t0)).toBe(game)
    const out = setOut(game, 1, true, t0)
    expect(out.seats[1]?.out).toBe(true)
    expect(out.history).toEqual([{ at: t0, turn: 1, seat: 1, what: 'out', delta: 1 }])
    expect(setOut(out, 1, true, t0 + 10)).toBe(out)
  })
  it('forfeits a seat: out, and the seat records forfeit', () => {
    const game = aGame()
    const t0 = 1_764_000_000_000
    const out = forfeit(game, 1, t0)
    expect(out.seats[1]?.out).toBe(true)
    expect(out.seats[1]?.out_by).toBe('forfeit')
    expect(out.history).toEqual([{ at: t0, turn: 1, seat: 1, what: 'out', delta: 1 }])
    // A seat already out does not forfeit again.
    expect(forfeit(out, 1, t0 + 10)).toBe(out)
    // Tapping Out brings it back and clears how it went out.
    const back = setOut(out, 1, false, t0 + 20)
    expect(back.seats[1]?.out_by).toBeNull()
  })
  it('gives a marker to one seat at a time, taking it from whoever had it', () => {
    let game = aGame()
    game = setMarker(game, 'monarch', 1)
    expect(game.monarch).toBe(1)
    game = setMarker(game, 'monarch', 3)
    expect(game.monarch).toBe(3)
    game = setMarker(game, 'monarch', null)
    expect(game.monarch).toBeNull()
    // The two markers are held apart.
    game = setMarker(game, 'initiative', 2)
    expect(game.initiative).toBe(2)
    expect(game.monarch).toBeNull()
  })

  it('passes the turn as a history event naming who now plays', () => {
    const game = aGame()
    const next = advanceTurn(game, 1_764_000_000_000)
    expect(next.active).toBe(1)
    // The first pass on does not lift the turn number.
    expect(next.turn).toBe(1)
    expect(next.history).toEqual([{ at: 1_764_000_000_000, turn: 1, seat: 1, what: 'turn', delta: 0, from: 0 }])
  })
  it('skips the seats that are out', () => {
    let game = aGame()
    game = setOut(game, 1, true)
    expect(advanceTurn(game).active).toBe(2)
  })
  it('lifts the turn number when the active seat comes round to first', () => {
    let game = aGame()
    game = advanceTurn(game) // 0 to 1
    game = advanceTurn(game) // 1 to 2
    game = advanceTurn(game) // 2 to 3
    expect(game.turn).toBe(1)
    game = advanceTurn(game) // 3 to 0, the seat that started
    expect(game.active).toBe(0)
    expect(game.turn).toBe(2)
  })
  it('counts round to the next seat not out after first when first is out', () => {
    let game = setOut(aGame(), 0, true)
    // Active is 0, out; the turn counts round to 1, the next seat not out after it, and lifts
    // when the walk steps over the seat that started.
    game = advanceTurn(game)
    expect(game.active).toBe(1)
    expect(game.turn).toBe(1)
    game = advanceTurn(game) // 1 to 2
    expect(game.turn).toBe(1)
    game = advanceTurn(game) // 2 to 3
    expect(game.turn).toBe(1)
    game = advanceTurn(game) // 3 to 1, past the out seat 0
    expect(game.active).toBe(1)
    expect(game.turn).toBe(2)
  })
  it('keeps the turn while the seat that started dies on its own turn', () => {
    // The first player dies on their own turn 5: players 2, 3 and 4 play turn 5, then turn 6.
    let game = aGame()
    for (let i = 0; i < 16; i++) game = advanceTurn(game)
    expect(game.turn).toBe(5)
    expect(game.active).toBe(0)
    game = setOut(game, 0, true)
    game = advanceTurn(game) // 0 (out) to 1: the walk does not step over the seat that started
    expect(game.active).toBe(1)
    expect(game.turn).toBe(5)
    game = advanceTurn(game) // 1 to 2
    expect(game.turn).toBe(5)
    game = advanceTurn(game) // 2 to 3
    expect(game.turn).toBe(5)
    game = advanceTurn(game) // 3 to 1, past the out seat 0: the turn lifts
    expect(game.active).toBe(1)
    expect(game.turn).toBe(6)
  })
  it('passes to nobody when every other seat is out, and stays as it is', () => {
    let game = aGame()
    game = setOut(game, 1, true)
    game = setOut(game, 2, true)
    game = setOut(game, 3, true)
    expect(advanceTurn(game)).toBe(game)
  })
})

describe('out by the rules', () => {
  const t0 = 1_764_000_000_000
  it('puts a seat out by 21 commander damage from one commander, with or without the dealing seat having a commander', () => {
    // The dealing seat has a commander: its Kozilek deals the 21.
    const withCmd = newGame('commander', 40, 'two-facing', [seat(1, 'Bren'), seat(2, 'Tavy', ['Kozilek'])])
    let a = withCmd
    for (let i = 0; i < 21; i++) a = changeDamage(a, 0, 1, 0, 1, t0 + i)
    expect(a.seats[0]?.out).toBe(true)
    expect(a.seats[0]?.out_by).toBe('damage')
    // The dealing seat has no commander: its damage counts as commander 0 all the same.
    let b = aGame()
    for (let i = 0; i < 21; i++) b = changeDamage(b, 0, 1, 0, 1, t0 + i)
    expect(b.seats[0]?.out_by).toBe('damage')
  })
  it('does not put a seat out by 20 from each of two partners', () => {
    // Two partners deal 20 each: neither reaches 21, and the life stays above 0, so the seat is in.
    const game = newGame('commander', 100, 'two-facing', [seat(1, 'Bren'), seat(2, 'Tavy', ['Kozilek', 'Emrakul'])])
    let pair = changeDamage(game, 0, 1, 0, 20, t0)
    pair = changeDamage(pair, 0, 1, 1, 20, t0 + 5000)
    expect(pair.seats[0]?.damage).toEqual([[], [20, 20]])
    expect(pair.seats[0]?.out).toBe(false)
  })
  it('puts a seat out by 10 poison, and not by 9', () => {
    const game = aGame()
    let poison = game
    for (let i = 0; i < 9; i++) poison = changePoison(poison, 1, 1, t0 + i)
    expect(poison.seats[1]?.poison).toBe(9)
    expect(poison.seats[1]?.out).toBe(false)
    const ten = changePoison(poison, 1, 1, t0 + 100)
    expect(ten.seats[1]?.poison).toBe(10)
    expect(ten.seats[1]?.out).toBe(true)
    expect(ten.seats[1]?.out_by).toBe('poison')
  })
})

describe('undo', () => {
  const t0 = 1_764_000_000_000

  it('reverses a life event exactly and removes it', () => {
    const game = aGame()
    const changed = changeLife(changeLife(game, 1, -5, t0), 1, -2, t0 + 3000)
    const undone = undoLast(changed)
    expect(undone.seats[1]?.life).toBe(35)
    expect(undone.history).toHaveLength(1)
    expect(undone.history[0]).toMatchObject({ delta: -5 })
    expect(undoLast(undone).seats[1]?.life).toBe(40)
    expect(undoLast(undone).history).toEqual([])
  })

  it('gives the life back with the commander damage', () => {
    const game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren', ['Kozilek']), seat(2, 'Tavy')])
    const hit = changeDamage(game, 0, 1, 0, 3, t0)
    const undone = undoLast(hit)
    expect(undone.seats[0]?.damage).toEqual([[], [0]])
    expect(undone.seats[0]?.life).toBe(40)
    expect(undone.history).toEqual([])
  })

  it('reverses poison, tax, out and the turn', () => {
    const game = aGame()
    const poisoned = changePoison(game, 1, 3, t0)
    expect(undoLast(poisoned).seats[1]?.poison).toBe(0)
    const taxed = changeTax(game, 1, 0, 2, t0)
    expect(undoLast(taxed).seats[1]?.tax).toEqual([0])
    // The counters a seat carries go back with them: the live games and the kept game read those.
    const carrying = addCounter(addCounter(game, 1, 'poison'), 1, 'tax')
    const values = (g: Game) => g.seats[1]?.counters.map((c) => c.value)
    expect(values(undoLast(changePoison(carrying, 1, 3, t0)))).toEqual([0, 0])
    expect(values(undoLast(changeTax(carrying, 1, 0, 2, t0)))).toEqual([0, 0])
    const out = setOut(game, 1, true, t0)
    expect(undoLast(out).seats[1]?.out).toBe(false)
    const turned = advanceTurn(game, t0)
    expect(undoLast(turned).turn).toBe(1)
    expect(undoLast(turned).history).toEqual([])
  })

  it('puts the reason a seat went out back when its Revive is undone', () => {
    const game = changePoison(aGame(), 1, 10)
    expect(game.seats[1]?.out).toBe(true)
    expect(game.seats[1]?.out_by).toBe('poison')
    const revived = setOut(game, 1, false)
    expect(revived.seats[1]?.out_by).toBeNull()
    const undone = undoLast(revived)
    expect(undone.seats[1]?.out).toBe(true)
    expect(undone.seats[1]?.out_by).toBe('poison')
    // A forfeit carries its reason the same way.
    const gone = forfeit(aGame(), 2)
    const back = setOut(gone, 2, false)
    const reversed = undoLast(back)
    expect(reversed.seats[2]?.out).toBe(true)
    expect(reversed.seats[2]?.out_by).toBe('forfeit')
  })

  it('with nothing to undo leaves the game as it is', () => {
    const game = aGame()
    expect(undoLast(game)).toBe(game)
  })
})

describe('the history lines', () => {
  const t0 = 1_764_000_000_000
  it('keeps one seat\u2019s taps one line also when another seat\u2019s taps come between', () => {
    const game = aGame()
    const hurt = changeLife(game, 1, -5, t0)
    const other = changeLife(hurt, 2, 2, t0 + 500)
    const back = changeLife(other, 1, -3, t0 + 1000)
    // Seat 1's two taps are one line; the seat 2 tap between them is its own.
    expect(back.history).toHaveLength(2)
    expect(back.history[0]).toMatchObject({ seat: 1, delta: -8 })
    expect(back.history[1]).toMatchObject({ seat: 2, delta: 2 })
    // Undo gives back exactly the life the line says.
    const first = undoLast(back)
    expect(first.seats[2]?.life).toBe(40)
    const second = undoLast(first)
    expect(second.seats[1]?.life).toBe(40)
  })
  it('drops a line whose taps cancel out', () => {
    const game = aGame()
    const hurt = changeLife(game, 1, -5, t0)
    const other = changeLife(hurt, 2, 2, t0 + 500)
    const even = changeLife(other, 1, 5, t0 + 1000)
    // The sum is 0: no line of the taps, and Undo has nothing of them to give back.
    expect(even.seats[1]?.life).toBe(40)
    expect(even.history).toHaveLength(1)
    expect(even.history[0]).toMatchObject({ seat: 2, delta: 2 })
    expect(undoLast(even).seats[2]?.life).toBe(40)
  })
  it('starts a new line once the window has passed', () => {
    const game = aGame()
    const hurt = changeLife(game, 1, -5, t0)
    const later = changeLife(hurt, 1, -3, t0 + 1500)
    expect(later.history).toHaveLength(2)
    expect(later.history[1]).toMatchObject({ seat: 1, delta: -3 })
  })
})

describe('the counters a seat carries', () => {
  it('starts a seat with no counters at all, in every format', () => {
    // A counter is on the tile only once its player enables one, whatever the format and the
    // commanders.
    for (const format of ['commander', 'standard', 'none'] as const) {
      const game = newGame(format, 40, 'two-facing', [seat(1, 'Bren', ['Urza', 'Lorthos']), seat(2, 'Tavy')])
      expect(game.seats[0]?.counters).toEqual([])
      expect(game.seats[1]?.counters).toEqual([])
    }
  })

  it('adds a counter at 0, and a second of a kind not at all', () => {
    let game = addCounter(aGame(), 0, 'treasure')
    expect(game.seats[0]?.counters.at(-1)).toEqual({ kind: 'treasure', name: '', value: 0 })
    expect(addCounter(game, 0, 'treasure')).toBe(game)
    // The custom one takes its name, 1 to 16 characters.
    game = addCounter(game, 0, 'custom', 'dibs')
    expect(game.seats[0]?.counters.at(-1)).toEqual({ kind: 'custom', name: 'dibs', value: 0 })
    expect(addCounter(game, 0, 'custom', 'a name too long to carry here')).toBe(game)
    expect(addCounter(game, 0, 'custom', '   ')).toBe(game)
    // A seat with commanders takes one tax per commander.
    const withCmd = newGame('none', 20, 'two-facing', [seat(1, 'Bren', ['Urza', 'Lorthos'])])
    expect(addCounter(withCmd, 0, 'tax').seats[0]?.counters).toEqual([
      { kind: 'tax', name: '', value: 0 },
      { kind: 'tax', name: '', value: 0 },
    ])
  })

  it('adds tax at a seat with no commander, as one entry, and takes it off again', () => {
    let game = aGame()
    expect(game.seats[1]?.commanders).toEqual([])
    const added = addCounter(game, 1, 'tax')
    expect(added.seats[1]?.counters).toEqual([{ kind: 'tax', name: '', value: 0 }])
    // Tax steps in twos, as it does everywhere, and the reset goes back to a single zero.
    const taxed = changeTax(added, 1, 0, 2)
    expect(taxed.seats[1]?.tax).toEqual([2])
    const off = removeCounter(taxed, 1, 'tax')
    expect(off.seats[1]?.tax).toEqual([0])
    expect(off.seats[1]?.counters.some((c) => c.kind === 'tax')).toBe(false)
    expect(removeCounter(off, 1, 'tax')).toBe(off)
  })

  it('changes a counter with a history event, never below 0, and undoes it exactly', () => {
    const t0 = 1_764_000_000_000
    let game = addCounter(aGame(), 0, 'treasure')
    game = changeCounter(game, 0, 'treasure', 3, t0)
    expect(game.seats[0]?.counters.find((c) => c.kind === 'treasure')?.value).toBe(3)
    expect(game.history.at(-1)).toMatchObject({ what: 'counter', delta: 3, counter: 'treasure' })
    game = changeCounter(game, 0, 'treasure', -5, t0 + 10)
    expect(game.seats[0]?.counters.find((c) => c.kind === 'treasure')?.value).toBe(0)
    expect(game.history.at(-1)?.delta).toBe(-3)
    const back = undoLast(game)
    expect(back.seats[0]?.counters.find((c) => c.kind === 'treasure')?.value).toBe(3)
    expect(back.history).toHaveLength(game.history.length - 1)
    // A counter the seat does not carry, and poison and tax with their own rules, change nothing.
    expect(changeCounter(game, 0, 'rad', 1)).toBe(game)
    expect(changeCounter(game, 0, 'poison', 1)).toBe(game)
    expect(changeCounter(game, 0, 'tax', 1)).toBe(game)
  })

  it('takes a counter off, poison and tax back to 0 with it', () => {
    let game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren', ['Urza'])])
    game = addCounter(game, 0, 'poison')
    game = addCounter(game, 0, 'tax')
    game = changePoison(game, 0, 4)
    game = changeTax(game, 0, 0, 2)
    game = removeCounter(game, 0, 'poison')
    expect(game.seats[0]?.poison).toBe(0)
    expect(game.seats[0]?.counters.some((c) => c.kind === 'poison')).toBe(false)
    game = removeCounter(game, 0, 'tax')
    expect(game.seats[0]?.tax).toEqual([0])
    expect(game.seats[0]?.counters.some((c) => c.kind === 'tax')).toBe(false)
    expect(removeCounter(game, 0, 'tax')).toBe(game)
  })

  it('keeps the poison and tax entries in step with the fields', () => {
    let game = newGame('none', 20, 'two-facing', [seat(1, 'Bren', ['Urza', 'Lorthos'])])
    game = addCounter(game, 0, 'poison')
    game = addCounter(game, 0, 'tax')
    game = changePoison(game, 0, 3)
    game = changeTax(game, 0, 0, 2)
    const counters = game.seats[0]?.counters ?? []
    expect(counters.find((c) => c.kind === 'poison')?.value).toBe(3)
    expect(counters.filter((c) => c.kind === 'tax').map((c) => c.value)).toEqual([2, 0])
  })
})

describe('the turn time', () => {
  it('counts while the seat is active and stops with the turn', () => {
    let game = resumeTurn(aGame(), 1000)
    expect(game.turn_since).toBe(1000)
    game = advanceTurn(game, 4000)
    expect(game.seats[0]?.time_ms).toBe(3000)
    expect(game.turn_since).toBe(4000)
    game = advanceTurn(game, 7000)
    expect(game.seats[1]?.time_ms).toBe(3000)
  })

  it('stops at a pause and starts again at a resume, counting nothing while stopped', () => {
    let game = resumeTurn(aGame(), 1000)
    game = pauseTurn(game, 4000)
    expect(game.turn_since).toBe(0)
    expect(game.seats[0]?.time_ms).toBe(3000)
    expect(pauseTurn(game, 5000)).toBe(game)
    game = resumeTurn(game, 6000)
    expect(game.turn_since).toBe(6000)
    // A clock already running is left as it is.
    expect(resumeTurn(game, 7000)).toBe(game)
    // The turn from 6000 to 9000 goes into the seat that was active, on top of the paused three.
    game = advanceTurn(game, 9000)
    expect(game.seats[0]?.time_ms).toBe(6000)
    expect(game.seats[1]?.time_ms).toBe(0)
  })

  it('loads a game stored before the clock and the counters with them stopped and at 0', () => {
    stubStorage()
    const stored = {
      id: 'old',
      format: 'commander',
      starting_life: 40,
      layout: 'two-facing',
      started_at: 1_764_000_000_000,
      turn: 3,
      active: 0,
      first: 0,
      monarch: null,
      initiative: null,
      seats: [
        {
          who: { kind: 'user', id: 1 },
          name: 'dana',
          colour: 'slate',
          art: null,
          deck: null,
          commanders: ['Urza'],
          life: 12,
          poison: 3,
          tax: [2],
          out: false,
          out_by: null,
          damage: [],
        },
      ],
      history: [],
    }
    localStorage.setItem('aethertap:game:1:old', JSON.stringify({ game: stored, changed: 0, base: null, sent: false }))
    const loaded = loadGame(dana, 'old')
    expect(loaded?.turn_since).toBe(0)
    expect(loaded?.seats[0]?.time_ms).toBe(0)
    // A seat stored without counters carries none: poison and tax stay with their own fields.
    expect(loaded?.seats[0]?.counters).toEqual([])
    // A game stored before the opening and `playing` were kept loads with no opening and as
    // playing, the state a game past its high roll is in.
    expect(loaded?.opening).toBeNull()
    expect(loaded?.playing).toBe(true)
  })

  it('keeps the counters and the turn time with the finished game', () => {
    let game = addCounter(aGame(), 0, 'poison')
    game = changePoison(game, 0, 4)
    game = {
      ...game,
      seats: game.seats.map((s, i) => (i === 0 ? { ...s, time_ms: 760000 } : s)),
    }
    const finished = finishedGame(game, 0)
    expect(finished.seats[0]?.counters).toEqual([{ kind: 'poison', name: '', value: 4 }])
    expect(finished.seats[0]?.time_ms).toBe(760000)
  })

  it('counts the running turn when the clock is stopped before the game is finished', () => {
    // The table and the Games page stop the clock before they build the finished game, so the
    // turn being played counts in the seat's time.
    const running = resumeTurn(aGame(), 1000)
    const paused = pauseTurn(running, 4000)
    const finished = finishedGame(paused, 0, 5000)
    expect(finished.seats[0]?.time_ms).toBe(3000)
  })
})

describe('the stored game', () => {
  it('saves and loads one game per user per device, each at its own key', () => {
    const store = stubStorage()
    const game = aGame()
    saveGame(dana, game)
    // A save is a player's change: the moment it was made is this device's own now, the server
    // does not have this state yet, and the entry holds the game beside them.
    const stored = JSON.parse(store.get(`aethertap:game:${dana}:${game.id}`) ?? 'null')
    expect(stored).toMatchObject({ changed: expect.any(Number), base: null, sent: false })
    expect(stored.game.id).toBe(game.id)
    expect(loadGame(dana, game.id)).toEqual({ ...game, facing: 'own' })
    // Another game of the user has its own key, and another user none of this one.
    expect(loadGame(dana, 'some-other-game')).toBeNull()
    expect(loadGame(2, game.id)).toBeNull()
  })

  it('saves and loads the opening and the playing state, so a reload shows the same game', () => {
    stubStorage()
    // A fresh game waits for the play button with its rolls; a reload shows the same rolls.
    const game = newGame('commander', 40, 'two-facing', [seat(1, 'Bren'), seat(2, 'Tavy')])
    saveGame(dana, game)
    const loaded = loadGame(dana, game.id)
    expect(loaded?.playing).toBe(false)
    expect(loaded?.opening).toEqual(game.opening)
    // Once the game has started, the opening is put away and the reload shows it playing.
    const started = startGame(loaded ?? game, 1_764_000_900_000)
    saveGame(dana, started)
    const back = loadGame(dana, game.id)
    expect(back?.playing).toBe(true)
    expect(back?.opening).toBeNull()
    expect(back?.turn_since).toBe(0)
  })

  it('reads a server state with the same defaults as a stored game', () => {
    // A state the server kept before the opening and `playing` were kept reads as playing.
    const game = readGame({ id: 'g', seats: [], active: 1 })
    expect(game?.opening).toBeNull()
    expect(game?.playing).toBe(true)
    expect(game?.first).toBe(1)
    // A state with an opening and the game waiting keeps them.
    const waiting = readGame({
      id: 'g',
      seats: [],
      opening: { rolls: [7, 12], winner: 1 },
      playing: false,
    })
    expect(waiting?.opening).toEqual({ rolls: [7, 12], winner: 1 })
    expect(waiting?.playing).toBe(false)
    // A value that is no game is no game.
    expect(readGame('not a game')).toBeNull()
    expect(readGame(null)).toBeNull()
    expect(readGame({ hello: 'world' })).toBeNull()
  })

  it('treats a value that does not parse, or is no game, as no game', () => {
    stubStorage()
    localStorage.setItem('aethertap:game:1:bad', 'not json at all')
    expect(loadGame(dana, 'bad')).toBeNull()
    localStorage.setItem('aethertap:game:1:bad', JSON.stringify({ hello: 'world' }))
    expect(loadGame(dana, 'bad')).toBeNull()
    localStorage.setItem('aethertap:game:1:bad', JSON.stringify({ game: null, changed: 0, base: null, sent: false }))
    expect(loadGame(dana, 'bad')).toBeNull()
  })

  it('clears the stored game', () => {
    const store = stubStorage()
    const game = aGame()
    saveGame(dana, game)
    clearGame(dana, game.id)
    expect(store.has(`aethertap:game:${dana}:${game.id}`)).toBe(false)
    expect(loadGame(dana, game.id)).toBeNull()
  })

  it('loads a game stored before the counters, with the missing fields empty', () => {
    stubStorage()
    // A game as the table stored it before this change: no counters, no history.
    const old = {
      id: 'abc',
      format: 'commander',
      starting_life: 40,
      layout: 'four-ends',
      started_at: 1_764_000_000_000,
      turn: 3,
      seats: [{ who: { kind: 'player', id: 1 }, name: 'Bren', colour: 'slate', art: null, deck: null, life: 35 }],
    }
    localStorage.setItem('aethertap:game:1:abc', JSON.stringify({ game: old, changed: 0, base: null, sent: false }))
    const game = loadGame(dana, 'abc')
    expect(game).not.toBeNull()
    expect(game?.turn).toBe(3)
    expect(game?.history).toEqual([])
    expect(game?.seats[0]?.commanders).toEqual([])
    expect(game?.seats[0]?.poison).toBe(0)
    expect(game?.seats[0]?.tax).toEqual([])
    expect(game?.seats[0]?.out).toBe(false)
    expect(game?.seats[0]?.mana).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
    expect(game?.seats[0]?.pool).toEqual([])
    // A game stored before the watched commanders were kept loads with none.
    expect(game?.seats[0]?.watch).toEqual([])
    expect(game?.seats[0]?.damage).toEqual([])
    expect(game?.seats[0]?.life).toBe(35)
    // A guest stored as a saved player is a guest by name.
    expect(game?.seats[0]?.who).toEqual({ kind: 'guest' })
    // A game stored before the active seat was kept loads with seat 0 active.
    expect(game?.active).toBe(0)
    // A game stored before `first`, `out_by` and the markers loads with them empty: `first`
    // starts as the active seat, and no marker has a holder.
    expect(game?.first).toBe(game?.active)
    expect(game?.monarch).toBeNull()
    expect(game?.initiative).toBeNull()
    expect(game?.seats[0]?.out_by).toBeNull()
    // A game stored before the facing was kept loads with it on its own edge.
    expect(game?.facing).toBe('own')
  })

  it('reads a stored seat pool per colour, from the array or the mana above 0', () => {
    const game = readGame({
      id: 'g',
      seats: [
        // An array of colours reads as those colours, kept in MANA_COLORS order.
        { name: 'dana', pool: ['G', 'W'] },
        // The old `true` with some mana reads the colours it holds above 0.
        { name: 'Bren', pool: true, mana: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 2 } },
        // The old `true` with no mana reads no colours, and must not crash.
        { name: 'Cyrus', pool: true },
        // A seat without the field reads no colours.
        { name: 'Dina' },
        // A colour above 0 reads on even with no array.
        { name: 'Esi', mana: { W: 0, U: 1, B: 0, R: 0, G: 0, C: 0 } },
      ],
      active: 0,
    })
    expect(game?.seats[0]?.pool).toEqual(['W', 'G'])
    expect(game?.seats[1]?.pool).toEqual(['C'])
    expect(game?.seats[2]?.pool).toEqual([])
    expect(game?.seats[3]?.pool).toEqual([])
    expect(game?.seats[4]?.pool).toEqual(['U'])
  })

  it('keeps the facing a stored game chose', () => {
    stubStorage()
    const flat = { ...aGame(), facing: 0 as const }
    saveGame(dana, flat)
    expect(loadGame(dana, flat.id)?.facing).toBe(0)
    const turned = { ...aGame(), facing: 270 as const }
    saveGame(dana, turned)
    expect(loadGame(dana, turned.id)?.facing).toBe(270)
    // A game stored with the old switch loads its true as 0, and its false as 'own'.
    localStorage.setItem(
      'aethertap:game:1:switched',
      JSON.stringify({ game: { ...aGame(), facing: true }, changed: 0, base: null, sent: false }),
    )
    expect(loadGame(dana, 'switched')?.facing).toBe(0)
    localStorage.setItem(
      'aethertap:game:1:switched',
      JSON.stringify({ game: { ...aGame(), facing: false }, changed: 0, base: null, sent: false }),
    )
    expect(loadGame(dana, 'switched')?.facing).toBe('own')
  })
})

/** A grid area as its four numbers: row start / column start / row end / column end. */
function areaOf(area: string): [number, number, number, number] {
  const [rs, cs, re, ce] = area.split(' / ').map(Number)
  if (rs === undefined || cs === undefined || re === undefined || ce === undefined) {
    throw new Error(`A grid area holds four numbers: ${area}`)
  }
  return [rs, cs, re, ce]
}

describe('the seat layouts', () => {
  it('holds the arrangements, each by its own key', () => {
    const keys = LAYOUTS.map((l) => l.key)
    expect(keys).toEqual([
      'two-facing',
      'two-sides',
      'three-open-bl',
      'three-open-br',
      'three-end-bottom',
      'three-open-tl',
      'three-open-tr',
      'three-end',
      'three-sides',
      'four-ends',
      'four-sides',
      'five-end-bottom',
      'five-open-bl',
      'five-open-br',
      'five-end',
      'five-open-tl',
      'five-open-tr',
      'five-ends',
      'six-sides',
      'six-ends',
    ])
    expect(new Set(keys).size).toBe(keys.length)
    for (const l of LAYOUTS) {
      expect(l.label.length).toBeGreaterThan(0)
      expect(l.rowFr).toHaveLength(l.rows)
      // A wide row is shorter than a side row: 3 against 5.
      for (const f of l.rowFr) expect([3, 5]).toContain(f)
    }
  })

  it('seats as many seats as its count, each within its grid', () => {
    for (const l of LAYOUTS) {
      expect(l.seats.length, l.key).toBe(l.count)
      for (const s of l.seats) {
        const [rs, cs, re, ce] = areaOf(s.area)
        expect(rs, l.key).toBeGreaterThanOrEqual(1)
        expect(cs, l.key).toBeGreaterThanOrEqual(1)
        expect(re, l.key).toBeLessThanOrEqual(l.rows + 1)
        expect(ce, l.key).toBeLessThanOrEqual(l.cols + 1)
        expect(re, l.key).toBeGreaterThan(rs)
        expect(ce, l.key).toBeGreaterThan(cs)
        expect([0, 90, 180, 270], l.key).toContain(s.rotate)
      }
    }
  })

  it('keeps two seats from overlapping', () => {
    for (const l of LAYOUTS) {
      const areas = l.seats.map((s) => areaOf(s.area))
      for (let i = 0; i < areas.length; i++) {
        for (let j = i + 1; j < areas.length; j++) {
          const a = areas[i]
          const b = areas[j]
          if (!a || !b) throw new Error('unreachable')
          const overlap = a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
          expect(overlap, `${l.key}: seats ${i} and ${j}`).toBe(false)
        }
      }
    }
  })

  it('numbers the seats clockwise round the table, starting at the top', () => {
    const layout = (key: string): Layout => {
      const l = LAYOUTS.find((x) => x.key === key)
      if (!l) throw new Error(`No layout ${key}`)
      return l
    }
    // Every seat as its grid area's four numbers and its rotation, in seat order.
    const cells = (key: string) => layout(key).seats.map((s) => [...areaOf(s.area), s.rotate])
    // Two facing: the top cell across the table first (180), then the bottom cell at 0.
    expect(cells('two-facing')).toEqual([
      [1, 1, 2, 2, 180],
      [2, 1, 3, 2, 0],
    ])
    // Two sides: the right-hand cell (270) comes before the left-hand one (90).
    expect(cells('two-sides')).toEqual([
      [1, 2, 2, 3, 270],
      [1, 1, 2, 2, 90],
    ])
    // Three open bottom left: the bottom left cell is empty, so the lap stops at the top left.
    expect(cells('three-open-bl')).toEqual([
      [1, 2, 2, 3, 270],
      [2, 2, 3, 3, 270],
      [1, 1, 2, 2, 90],
    ])
    // Three end bottom: the side row first from the top right, then the wide bottom, then left.
    expect(cells('three-end-bottom')).toEqual([
      [1, 2, 2, 3, 270],
      [2, 1, 3, 3, 0],
      [1, 1, 2, 2, 90],
    ])
    // Four ends: top (180), middle right (270), bottom (0), middle left (90).
    expect(cells('four-ends')).toEqual([
      [1, 1, 2, 3, 180],
      [2, 2, 3, 3, 270],
      [3, 1, 4, 3, 0],
      [2, 1, 3, 2, 90],
    ])
    // Five ends, no longer offered but still drawn: top (180), middle right (270), the bottom
    // pair both at 0 with the right one first, then middle left (90).
    expect(cells('five-ends')).toEqual([
      [1, 1, 2, 3, 180],
      [2, 2, 3, 3, 270],
      [3, 2, 4, 3, 0],
      [3, 1, 4, 2, 0],
      [2, 1, 3, 2, 90],
    ])
    // Six sides: one lap clockwise, from the top right round to the top left last.
    expect(cells('six-sides')).toEqual([
      [1, 2, 2, 3, 270],
      [2, 2, 3, 3, 270],
      [3, 2, 4, 3, 270],
      [3, 1, 4, 2, 90],
      [2, 1, 3, 2, 90],
      [1, 1, 2, 2, 90],
    ])
  })

  it('offers the layouts for a player count, in the picker order', () => {
    expect(layoutsFor(2).map((l) => l.key)).toEqual(['two-facing', 'two-sides'])
    expect(layoutsFor(3).map((l) => l.key)).toEqual([
      'three-open-bl',
      'three-open-br',
      'three-end-bottom',
      'three-open-tl',
      'three-open-tr',
      'three-end',
    ])
    expect(layoutsFor(4).map((l) => l.key)).toEqual(['four-ends', 'four-sides'])
    expect(layoutsFor(5).map((l) => l.key)).toEqual([
      'five-end-bottom',
      'five-open-bl',
      'five-open-br',
      'five-end',
      'five-open-tl',
      'five-open-tr',
    ])
    expect(layoutsFor(6).map((l) => l.key)).toEqual(['six-sides', 'six-ends'])
    expect(layoutsFor(7)).toEqual([])
    for (const count of [2, 3, 4, 5, 6]) {
      for (const l of layoutsFor(count)) {
        expect(l.count).toBe(count)
        expect(l.offered).toBe(true)
      }
    }
    // The two arrangements the picker no longer offers stay in the data for stored games.
    const kept = LAYOUTS.filter((l) => !l.offered).map((l) => l.key)
    expect(kept).toEqual(['three-sides', 'five-ends'])
  })

  it('names the empty cells of a layout, and none of the full ones', () => {
    const layout = (key: string): Layout => {
      const l = LAYOUTS.find((x) => x.key === key)
      if (!l) throw new Error(`No layout ${key}`)
      return l
    }
    expect(emptyAreas(layout('three-open-bl'))).toEqual(['2 / 1 / 3 / 2'])
    expect(emptyAreas(layout('three-open-tl'))).toEqual(['1 / 1 / 2 / 2'])
    expect(emptyAreas(layout('five-open-br'))).toEqual(['3 / 2 / 4 / 3'])
    expect(emptyAreas(layout('four-ends'))).toEqual([])
  })

  it('transposes a layout for a table wider than tall', () => {
    const two = LAYOUTS.find((l) => l.key === 'two-facing')
    if (!two) throw new Error('No layout two-facing')
    const turned = transposeLayout(two)
    expect(turned.cols).toBe(two.rows)
    expect(turned.rows).toBe(two.cols)
    // The wide top becomes the right column reading from the right, the wide bottom the left one.
    expect(turned.seats).toEqual([
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ])
    // Every layout keeps its seats, each within its turned grid.
    for (const l of LAYOUTS) {
      const t = transposeLayout(l)
      expect(t.seats, l.key).toHaveLength(l.seats.length)
      for (const s of t.seats) {
        const [, , re, ce] = areaOf(s.area)
        expect(re, l.key).toBeLessThanOrEqual(t.rows + 1)
        expect(ce, l.key).toBeLessThanOrEqual(t.cols + 1)
        expect([0, 90, 180, 270], l.key).toContain(s.rotate)
      }
    }
  })
})

describe('winnerSeat', () => {
  it('is the sole seat left when exactly one is not out', () => {
    let game = aGame()
    // With everyone still in there is no winner yet.
    expect(winnerSeat(game)).toBeNull()
    game = setOut(game, 0, true)
    game = setOut(game, 1, true)
    game = setOut(game, 2, true)
    expect(winnerSeat(game)).toBe(3)
  })
  it('is null when every seat is out or more than one is still in', () => {
    let game = aGame()
    game = setOut(game, 0, true)
    expect(winnerSeat(game)).toBeNull()
    game = setOut(game, 1, true)
    game = setOut(game, 2, true)
    game = setOut(game, 3, true)
    expect(winnerSeat(game)).toBeNull()
  })
  it('counts a seat below 0 life as still in until it declares death', () => {
    let game = aGame()
    game = setOut(game, 0, true)
    game = setOut(game, 1, true)
    game = setOut(game, 2, true)
    const hurt = changeLife(game, 3, -45)
    expect(hurt.seats[3]?.life).toBe(-5)
    expect(hurt.seats[3]?.out).toBe(false)
    // The seat at -5 is still in, so it is the one left and the winner.
    expect(winnerSeat(hurt)).toBe(3)
    // Once it declares death there is no seat left and no winner.
    expect(winnerSeat(declareDeath(hurt, 3))).toBeNull()
  })
})

describe('finishedGame', () => {
  it('builds the payload the server saves, from ms to seconds', () => {
    let game = aGame()
    game = setOut(game, 0, true)
    game = setOut(game, 1, true)
    game = setOut(game, 2, true)
    const finished = finishedGame(game, winnerSeat(game), 1_764_003_600_000)
    expect(finished.device_id).toBe(game.id)
    expect(finished.format).toBe('commander')
    expect(finished.starting_life).toBe(40)
    expect(finished.layout).toBe('four-ends')
    expect(finished.started_at).toBe(1_764_000_000)
    expect(finished.ended_at).toBe(1_764_003_600)
    expect(finished.turns).toBe(game.turn)
    expect(finished.winner).toBe(3)
    // The game's starting seat goes with it, so the server can count the games started.
    expect(finished.first_seat).toBe(game.first)
    expect(finished.seats).toHaveLength(4)
    // A saved-player seat carries its player id and no user, deck or deck name.
    expect(finished.seats[0]).toMatchObject({
      guest: true,
      user: null,
      deck: null,
      deck_name: null,
      name: 'Bren',
      out: true,
    })
  })
})

describe('what the server knows of a stored game', () => {
  it('keeps a clock change as it is, with changed and sent as they were', () => {
    stubStorage()
    const game = aGame()
    saveGame(dana, game)
    const before = loadStored(dana, game.id)
    // A player's change: sent is false and changed is now.
    expect(before?.sent).toBe(false)
    // The turn clock stops and starts: kept, but not a player's change.
    const paused = pauseTurn(resumeTurn(game, 1_764_000_000_000), 1_764_000_060_000)
    expect(paused.turn_since).toBe(0)
    keepGame(dana, paused)
    const after = loadStored(dana, game.id)
    expect(after?.game.turn_since).toBe(0)
    expect(after?.changed).toBe(before?.changed)
    expect(after?.sent).toBe(false)
  })
  it('keeps a copy taken from the server as sent, with its moment as the base', () => {
    stubStorage()
    const game = aGame()
    takeGame(dana, game, 1_764_000_000_000)
    const stored = loadStored(dana, game.id)
    expect(stored?.base).toBe(1_764_000_000_000)
    expect(stored?.sent).toBe(true)
    // A send that went through settles the copy only while its state is still the one stored:
    // the server's moment is the new base, and the copy is sent when nothing changed meanwhile.
    const entry = (changed: number) => JSON.stringify({ game, changed, base: null, sent: false })
    localStorage.setItem('aethertap:game:1:send', entry(100))
    markSent(dana, 'send', 200, 100)
    expect(loadStored(dana, 'send')).toMatchObject({ base: 200, sent: true })
    // A change made meanwhile: the send settles on the old state, and the copy is not sent.
    localStorage.setItem('aethertap:game:1:send', entry(101))
    markSent(dana, 'send', 200, 100)
    expect(loadStored(dana, 'send')).toMatchObject({ base: 200, sent: false })
    // A save keeps the base and marks the copy not sent.
    saveGame(dana, game)
    expect(loadStored(dana, game.id)).toMatchObject({ base: 1_764_000_000_000, sent: false })
  })
  it('lists every stored game of the user, and leaves a bad value out', () => {
    stubStorage()
    const first = aGame()
    const second = aGame()
    saveGame(dana, first)
    saveGame(dana, second)
    saveGame(2, aGame())
    localStorage.setItem('aethertap:game:1:bad', 'not json')
    const stored = loadGames(dana)
    expect(stored.map((e) => e.game.id).sort()).toEqual([first.id, second.id].sort())
    expect(loadGames(2)).toHaveLength(1)
  })
  it('keeps the writer id once per device', () => {
    stubStorage()
    const first = writerId()
    expect(first).not.toBe('')
    expect(writerId()).toBe(first)
  })
  it('catches a write that throws, so a full storage never breaks a tap', () => {
    const store = stubStorage()
    const game = aGame()
    saveGame(dana, game)
    // The storage is full from here on: every write throws.
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new DOMException('quota exceeded')
      },
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size
      },
    })
    // The tap goes on: nothing throws, and the game in memory is the one after the tap.
    const next = changeLife(game, 0, -5)
    expect(() => saveGame(dana, next)).not.toThrow()
    expect(next.seats[0]?.life).toBe(35)
  })
})

describe('the move from the old keys', () => {
  it('moves the stored game and the waiting list to the user\u2019s id, and removes the old', () => {
    const store = stubStorage()
    const game = aGame()
    localStorage.setItem('aethertap:game:dana', JSON.stringify({ ...game, updated_at: 1_764_000_000_000 }))
    const waiting = finishedGame(aGame(), null)
    localStorage.setItem('aethertap:unsent:dana', JSON.stringify([waiting]))
    migrateStored(dana, 'dana')
    // The game moves to its own key with base null and not sent, and its old moment is changed.
    expect(loadGame(dana, game.id)).toMatchObject({ id: game.id })
    expect(loadStored(dana, game.id)).toMatchObject({ changed: 1_764_000_000_000, base: null, sent: false })
    // The waiting list moves to the user's id.
    expect(loadUnsent(dana)).toEqual([waiting])
    // The old keys go, and a mark keeps the move from running again.
    expect(store.has('aethertap:game:dana')).toBe(false)
    expect(store.has('aethertap:unsent:dana')).toBe(false)
    expect(store.has('aethertap:moved:dana')).toBe(true)
  })
  it('runs once, and a second run leaves what the new keys hold', () => {
    stubStorage()
    const game = aGame()
    localStorage.setItem('aethertap:game:dana', JSON.stringify(game))
    migrateStored(dana, 'dana')
    // A player's change under the new keys after the move.
    const changed = changeLife(game, 0, -5)
    saveGame(dana, changed)
    // The move does not run again over it.
    migrateStored(dana, 'dana')
    expect(loadGame(dana, game.id)?.seats[0]?.life).toBe(35)
  })
  it('leaves the old keys when the move cannot be written whole', () => {
    const store = stubStorage()
    const game = aGame()
    store.set('aethertap:game:dana', JSON.stringify(game))
    // The storage is full from here on: every write throws.
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new DOMException('quota exceeded')
      },
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size
      },
    })
    // Nothing is lost: the old key stays, and the move is tried again next time.
    expect(() => migrateStored(dana, 'dana')).not.toThrow()
    expect(store.has('aethertap:game:dana')).toBe(true)
  })
})

describe('the unsent list', () => {
  it('starts empty and keeps what is pushed to it, oldest first', () => {
    stubStorage()
    expect(loadUnsent(dana)).toEqual([])
    const first = finishedGame(aGame(), null)
    expect(pushUnsent(dana, first)).toHaveLength(1)
    expect(loadUnsent(dana)).toEqual([first])
    const second = finishedGame(aGame(), 1)
    pushUnsent(dana, second)
    expect(loadUnsent(dana)).toEqual([first, second])
  })
  it('never holds the same game twice', () => {
    stubStorage()
    const game = aGame()
    const first = finishedGame(game, null)
    pushUnsent(dana, first)
    // The same game ended again, with another winner: it replaces what waits of it, once.
    const again = finishedGame(game, 1)
    pushUnsent(dana, again)
    expect(loadUnsent(dana)).toEqual([again])
  })
  it('clears when the list is emptied and reads a bad value as none', () => {
    const store = stubStorage()
    pushUnsent(dana, finishedGame(aGame(), null))
    expect(store.has('aethertap:unsent:1')).toBe(true)
    saveUnsent(dana, [])
    expect(store.has('aethertap:unsent:1')).toBe(false)
    expect(loadUnsent(dana)).toEqual([])
    // A value that does not parse, or is not a list, is no list.
    localStorage.setItem('aethertap:unsent:1', 'not json')
    expect(loadUnsent(dana)).toEqual([])
    localStorage.setItem('aethertap:unsent:1', JSON.stringify({ hello: 'world' }))
    expect(loadUnsent(dana)).toEqual([])
  })
})

describe('waitsForRetry', () => {
  it('queues a send that got no answer at all', () => {
    // A network failure is not an ApiError, so it waits and is sent again.
    expect(waitsForRetry(new TypeError('Failed to fetch'))).toBe(true)
    expect(waitsForRetry(new Error('boom'))).toBe(true)
  })
  it('queues a server error of 500 and above', () => {
    expect(waitsForRetry(new ApiError(500, 'Server error'))).toBe(true)
    expect(waitsForRetry(new ApiError(503, 'Paused'))).toBe(true)
  })
  it('queues a session ended (401) or held (403, a password change or two factor is due)', () => {
    // The game itself was not refused; an answer may come once the session is whole again.
    expect(waitsForRetry(new ApiError(401, 'Sign in'))).toBe(true)
    expect(waitsForRetry(new ApiError(403, 'Set up two factor'))).toBe(true)
  })
  it('does not queue a refusal, an ApiError below 500', () => {
    expect(waitsForRetry(new ApiError(400, 'A game holds 2 to 6 seats'))).toBe(false)
    expect(waitsForRetry(new ApiError(404, 'Not found'))).toBe(false)
  })
})

describe('withoutGame', () => {
  it('lets only the game it is matched to go', () => {
    const first = finishedGame(aGame(), null)
    const second = finishedGame(aGame(), 1)
    expect(withoutGame([first, second], first)).toEqual([second])
    expect(withoutGame([first], first)).toEqual([])
  })
})

describe('sendWaiting', () => {
  it('keeps a game the session ended (401) or is held (403) for, and refuses none', async () => {
    stubStorage()
    const held = finishedGame(aGame(), null)
    pushUnsent(dana, held)
    const send = vi.fn(async () => {
      throw new ApiError(403, 'Set up two factor')
    })
    const result = await sendWaiting(dana, send)
    expect(result).toMatchObject({ sent: 0, refused: 0, message: null, waiting: 1 })
    expect(loadUnsent(dana)).toEqual([held])
  })
  it('drops a real refusal with its reason', async () => {
    stubStorage()
    const refused = finishedGame(aGame(), null)
    pushUnsent(dana, refused)
    const send = vi.fn(async () => {
      throw new ApiError(400, 'A game holds 2 to 6 seats')
    })
    const result = await sendWaiting(dana, send)
    expect(result).toMatchObject({ sent: 0, refused: 1, message: 'A game holds 2 to 6 seats', waiting: 0 })
    expect(loadUnsent(dana)).toEqual([])
  })
  it('keeps a game finished in another tab meanwhile, letting only the sent one go', async () => {
    stubStorage()
    const first = finishedGame(aGame(), null)
    const other = finishedGame(aGame(), 1)
    pushUnsent(dana, first)
    const send = vi.fn(async () => {
      // Another tab finishes a game while this send goes; the list as it stands holds both.
      pushUnsent(dana, other)
    })
    const result = await sendWaiting(dana, send)
    expect(result).toMatchObject({ sent: 1, refused: 0, waiting: 1 })
    expect(loadUnsent(dana)).toEqual([other])
  })
})
describe('pickDistinctColours', () => {
  it('deals count distinct colours from the eight', () => {
    const keys = new Set(PLAYER_COLOURS.map((c) => c.key))
    for (const count of [2, 4, 6]) {
      const dealt = pickDistinctColours(count)
      expect(dealt).toHaveLength(count)
      expect(new Set(dealt).size).toBe(count)
      for (const c of dealt) expect(keys.has(c)).toBe(true)
    }
  })
  it('uses the injected random function, so the same one deals the same colours', () => {
    const rand = () => 0.3
    expect(pickDistinctColours(4, rand)).toEqual(pickDistinctColours(4, rand))
    // A random that always returns just under 1 swaps nothing, dealing the eight in their order.
    expect(pickDistinctColours(8, () => 0.99)).toEqual(PLAYER_COLOURS.map((c) => c.key))
  })
  it('never deals more than the eight there are', () => {
    expect(pickDistinctColours(9)).toHaveLength(8)
    expect(pickDistinctColours(0)).toHaveLength(0)
  })
})

describe('commanderText', () => {
  it('joins partners with " & " and is nothing for a seat that leads with none', () => {
    expect(commanderText(['Urza, Lord High Artificer'])).toBe('Urza, Lord High Artificer')
    expect(commanderText(['Urza, Lord High Artificer', 'Lorthos, the Tidemaker'])).toBe(
      'Urza, Lord High Artificer & Lorthos, the Tidemaker',
    )
    expect(commanderText([])).toBe('')
  })
})

describe('lendersOf', () => {
  const deck = (deck_id: number, user_id: number, username: string): GameDeck => ({
    user_id,
    username,
    deck_id,
    name: `Deck ${deck_id}`,
    format: null,
    commanders: [],
    art: null,
  })
  const decks = [deck(1, 1, 'wise'), deck(2, 2, 'marta'), deck(3, 2, 'marta'), deck(4, 3, 'luca')]

  it('groups the decks by the player who lends them, leaving out the player in the seat', () => {
    expect(lendersOf(decks, 1).map((l) => [l.username, l.decks.map((d) => d.deck_id)])).toEqual([
      ['luca', [4]],
      ['marta', [2, 3]],
    ])
  })

  it('lends a guest the decks of every other player', () => {
    expect(lendersOf(decks, null).flatMap((l) => l.decks.map((d) => d.deck_id))).toEqual([4, 2, 3, 1])
  })
})

describe('unclaimedSeats', () => {
  it('builds every seat unclaimed, named by its seat number', () => {
    const seats = unclaimedSeats(4, ['crimson', 'amber', 'moss', 'teal'])
    expect(seats.map((s) => s.name)).toEqual(['Player 1', 'Player 2', 'Player 3', 'Player 4'])
    for (const s of seats) {
      expect(s.who).toBeNull()
      expect(s.deck).toBeNull()
      expect(s.art).toBeNull()
      expect(s.commanders).toEqual([])
    }
    expect(seats.map((s) => s.colour)).toEqual(['crimson', 'amber', 'moss', 'teal'])
  })
})

describe('claimSeat and unclaimSeat', () => {
  const claim: SeatClaim = {
    who: { kind: 'user', id: 1 },
    name: 'Dan the third',
    deck: { id: 7, name: 'Partner decks' },
    commanders: ['Urza, Lord High Artificer', 'Lorthos, the Tidemaker'],
    art: '/img/mpc/drive-one?w=600',
  }
  it('claims a seat with its who, name, deck, commanders and art', () => {
    const game = claimSeat(newGame('none', 20, 'two-facing', unclaimedSeats(2, ['slate', 'sand'])), 0, claim)
    const seat = game.seats[0]
    expect(seat?.who).toEqual({ kind: 'user', id: 1 })
    expect(seat?.name).toBe('Dan the third')
    expect(seat?.deck).toEqual({ id: 7, name: 'Partner decks' })
    expect(seat?.commanders).toEqual(['Urza, Lord High Artificer', 'Lorthos, the Tidemaker'])
    expect(seat?.art).toBe('/img/mpc/drive-one?w=600')
    // The other seat is left as it was.
    expect(game.seats[1]?.who).toBeNull()
  })
  it('takes a guest colour only when no other seat wears it', () => {
    let game = newGame('none', 20, 'two-facing', unclaimedSeats(2, ['slate', 'crimson']))
    const guest: SeatClaim = {
      who: { kind: 'guest' },
      name: 'Bren',
      deck: null,
      commanders: ['Jodah, the Unmaker'],
      art: null,
      colour: 'crimson',
    }
    // Seat 1 already wears crimson, so seat 0 keeps its dealt slate.
    game = claimSeat(game, 0, guest)
    expect(game.seats[0]?.colour).toBe('slate')
    // Seat 1 wears it itself, so taking it changes nothing there.
    game = claimSeat(game, 1, guest)
    expect(game.seats[1]?.colour).toBe('crimson')
    // A guest with a colour no seat wears takes it.
    game = claimSeat(game, 0, { ...guest, colour: 'teal' })
    expect(game.seats[0]?.colour).toBe('teal')
  })
  it('unclaims a seat back to Player N, keeping its colour and counters', () => {
    let game = newGame('none', 20, 'two-facing', unclaimedSeats(2, ['slate', 'sand']))
    game = addCounter(game, 0, 'treasure')
    game = claimSeat(game, 0, claim)
    game = unclaimSeat(game, 0)
    const seat = game.seats[0]
    expect(seat?.who).toBeNull()
    expect(seat?.name).toBe('Player 1')
    expect(seat?.deck).toBeNull()
    expect(seat?.commanders).toEqual([])
    expect(seat?.art).toBeNull()
    expect(seat?.colour).toBe('slate')
    expect(seat?.counters).toEqual([{ kind: 'treasure', name: '', value: 0 }])
  })
  it('sends an unclaimed seat with no user and no guest, keeping its name', () => {
    const game = newGame('none', 20, 'two-facing', unclaimedSeats(2, ['slate', 'sand']))
    const finished = finishedGame(game, null)
    expect(finished.seats[0]).toMatchObject({ user: null, guest: false, name: 'Player 1' })
    expect(finished.seats[1]).toMatchObject({ user: null, guest: false, name: 'Player 2' })
  })
})

describe('a new game id', () => {
  it('is a version 4 UUID also where crypto.randomUUID is missing (plain http)', () => {
    const real = crypto.randomUUID
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
    try {
      expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: real, configurable: true })
    }
  })
})
