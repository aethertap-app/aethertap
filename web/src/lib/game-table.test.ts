import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addCounter,
  advanceTurn,
  changeCounter,
  changeDamage,
  changeLife,
  changePoison,
  changeTax,
  highRollWinners,
  loadGame,
  newGame,
  rollDie,
  rollHigh,
  saveGame,
  setOut,
  setPool,
  setWatch,
  startGame,
  type NewSeat,
  type SeatWho,
} from '@/lib/game'
import {
  canTick,
  clockText,
  coinFlip,
  eventWords,
  historyTurns,
  holeInTile,
  tileCorners,
  isLowLife,
  keyClick,
  leaveWay,
  longPressTracker,
  needsUnderline,
  openingSeenKey,
  restartGame,
  rollUp,
  seatBadges,
  selName,
  selValue,
  shouldTickLife,
  stepSel,
  tapLife,
  tickDirection,
  turnedMovement,
  addAtOne,
  changeStarts,
  damageName,
  outReason,
  takeOff,
} from '@/lib/game-table'

/** A stand-in for localStorage, so the helpers never touch the real one. */
function stubStorage(): void {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  })
}

const seats: NewSeat[] = [
  {
    who: { kind: 'user', id: 1 } as SeatWho,
    name: 'dana',
    colour: 'slate' as const,
    art: null,
    deck: null,
    commanders: [],
  },
  {
    who: { kind: 'guest' } as SeatWho,
    name: 'Bren',
    colour: 'crimson' as const,
    art: null,
    deck: null,
    commanders: ['Kozilek, the Great Distortion'],
  },
]

/** The user's id, as the stored games are kept by it. */
const dana = 1

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the clock text', () => {
  const t0 = 1_764_000_000_000
  it('reads 00:00 at the start and 00:59 within the first minute', () => {
    expect(clockText(t0, t0)).toBe('00:00')
    expect(clockText(t0, t0 + 59_000)).toBe('00:59')
  })
  it('carries an hour past one, like 1:01:00 at 61 minutes', () => {
    expect(clockText(t0, t0 + 61 * 60_000)).toBe('1:01:00')
    expect(clockText(t0, t0 + 3_661_000)).toBe('1:01:01')
  })
  it('never goes negative', () => {
    expect(clockText(t0, t0 - 5000)).toBe('00:00')
  })
})

describe('a die roll', () => {
  it('rolls from 1 to the number of sides', () => {
    expect(rollDie(20, () => 0)).toBe(1)
    expect(rollDie(20, () => 0.999)).toBe(20)
    expect(rollDie(6, () => 0)).toBe(1)
    expect(rollDie(6, () => 0.999)).toBe(6)
    expect(rollDie(1000, () => 0.5)).toBe(501)
  })
})

describe('the high roll', () => {
  it('finds every seat holding the highest roll, ties included', () => {
    expect(highRollWinners([5, 12, 12, 3])).toEqual([1, 2])
    expect(highRollWinners([7])).toEqual([0])
    expect(highRollWinners([4, 4])).toEqual([0, 1])
    expect(highRollWinners([])).toEqual([])
  })
  it('rolls the tied seats again until one holds the highest alone', () => {
    // 10, 16, 16 is a tie between seats 1 and 2; they roll 20 and 1.
    const values = [0.45, 0.75, 0.75, 0.95, 0.04]
    let i = 0
    const rand = () => values[i++] ?? 0.5
    const { rolls, winner } = rollHigh(3, rand)
    expect(rolls).toEqual([10, 20, 1])
    expect(winner).toBe(1)
  })
  it('stops at the first clear winner without rolling again', () => {
    const values = [0.1, 0.9, 0.5]
    let i = 0
    const rand = () => values[i++] ?? 0.5
    const { rolls, winner } = rollHigh(3, rand)
    expect(rolls).toEqual([3, 19, 11])
    expect(winner).toBe(1)
    expect(i).toBe(3)
  })
})

describe('a tap on a panel', () => {
  it('adds or takes one and stores it at once, leaving the game given untouched', () => {
    stubStorage()
    const game = newGame('commander', 40, 'two-facing', seats)
    saveGame(dana, game)
    const lower = tapLife(dana, game, 1, -1)
    expect(lower.seats[1]?.life).toBe(39)
    expect(game.seats[1]?.life).toBe(40)
    expect(loadGame(dana, game.id)?.seats[1]?.life).toBe(39)
    const higher = tapLife(dana, lower, 0, 1)
    expect(higher.seats[0]?.life).toBe(41)
    expect(loadGame(dana, game.id)?.seats[0]?.life).toBe(41)
  })
})

describe('Restart', () => {
  it('puts every life back to the starting life, the counters fresh and the turn to 1, stored', () => {
    stubStorage()
    let played = newGame('standard', 20, 'two-facing', seats)
    played = advanceTurn(played)
    played = changePoison(played, 0, 3)
    played = {
      ...played,
      seats: played.seats.map((s, i) => (i === 0 ? { ...s, life: 7 } : s)),
      monarch: 0,
      initiative: 1,
    }
    saveGame(dana, played)
    const next = restartGame(dana, played)
    // A true new start: a new high roll decides who begins, and the table waits for the play
    // button, as after New game. No Monarch, no Initiative, turn 1, and the start at zero until
    // play is tapped.
    expect(next.playing).toBe(false)
    expect(next.opening).not.toBeNull()
    expect(next.active).toBe(next.opening?.winner)
    expect(next.first).toBe(next.opening?.winner)
    expect(next.turn).toBe(1)
    // The start is now, as `newGame` does, not zero: zero would show a start in 1970. Play sets
    // it again.
    expect(Date.now() - next.started_at).toBeLessThan(60_000)
    expect(startGame(next, 1_764_000_900_000).started_at).toBe(1_764_000_900_000)
    expect(next.turn_since).toBe(0)
    expect(next.monarch).toBeNull()
    expect(next.initiative).toBeNull()
    expect(next.seats.map((s) => s.life)).toEqual([20, 20])
    expect(next.seats[0]?.poison).toBe(0)
    expect(next.seats[1]?.tax).toEqual([0])
    expect(next.seats[0]?.out).toBe(false)
    expect(next.history).toEqual([])
    // Seats, decks, format, layout and facing stay.
    expect(next.seats.map((s) => s.name)).toEqual(['dana', 'Bren'])
    expect(next.format).toBe('standard')
    expect(next.layout).toBe('two-facing')
    // Stored at once.
    expect(loadGame(dana, next.id)?.turn).toBe(1)
    expect(loadGame(dana, next.id)?.seats.map((s) => s.life)).toEqual([20, 20])
  })
})

describe('the coin', () => {
  it('flips to heads or tails', () => {
    expect(coinFlip(() => 0.4)).toBe('heads')
    expect(coinFlip(() => 0.5)).toBe('tails')
  })
})

describe('a press on a tile', () => {
  it('gives one on a short tap and nothing else', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let taps = 0
    let longs = 0
    tracker.start(
      1,
      () => taps++,
      () => longs++,
    )
    vi.advanceTimersByTime(499)
    tracker.end(1)
    expect(taps).toBe(1)
    expect(longs).toBe(0)
    vi.advanceTimersByTime(2000)
    expect(taps).toBe(1)
    expect(longs).toBe(0)
  })
  it('keeps giving the ten every repeat time while the hold goes on', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let taps = 0
    let longs = 0
    tracker.start(
      1,
      () => taps++,
      () => longs++,
    )
    // A hold of 1600 ms fires three times: at 500, 1000 and 1500 ms. The tap never comes.
    vi.advanceTimersByTime(1600)
    expect(longs).toBe(3)
    expect(taps).toBe(0)
    // Letting go stops the repeats for good.
    tracker.end(1)
    vi.advanceTimersByTime(2000)
    expect(longs).toBe(3)
    expect(taps).toBe(0)
  })
  it('stops the repeats when the press ends between two of them', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let taps = 0
    let longs = 0
    tracker.start(
      1,
      () => taps++,
      () => longs++,
    )
    // End at 1200 ms: the presses at 500 and 1000 have fired, the one at 1500 never comes.
    vi.advanceTimersByTime(1200)
    expect(longs).toBe(2)
    tracker.end(1)
    vi.advanceTimersByTime(3000)
    expect(longs).toBe(2)
    expect(taps).toBe(0)
  })
  it('stops the repeats when the press is cancelled mid-hold', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let longs = 0
    tracker.start(
      1,
      () => {},
      () => longs++,
    )
    vi.advanceTimersByTime(600)
    expect(longs).toBe(1)
    tracker.cancel(1)
    vi.advanceTimersByTime(3000)
    expect(longs).toBe(1)
  })
  it('fires a hold once when it has no repeat, however long it is held', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500, null)
    let taps = 0
    let longs = 0
    tracker.start(
      1,
      () => taps++,
      () => longs++,
    )
    // The hold fires its one take at 500 ms and never again; letting go gives no tap.
    vi.advanceTimersByTime(5000)
    expect(longs).toBe(1)
    tracker.end(1)
    vi.advanceTimersByTime(2000)
    expect(longs).toBe(1)
    expect(taps).toBe(0)
  })
  it('gives nothing when the pointer slides off or is cancelled', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let taps = 0
    let longs = 0
    tracker.start(
      1,
      () => taps++,
      () => longs++,
    )
    vi.advanceTimersByTime(100)
    tracker.cancel(1)
    vi.advanceTimersByTime(2000)
    expect(taps).toBe(0)
    expect(longs).toBe(0)
  })
  it('keeps one press per pointer and stops them apart', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let aTaps = 0
    let aLongs = 0
    let bTaps = 0
    let bLongs = 0
    tracker.start(
      1,
      () => aTaps++,
      () => aLongs++,
    )
    tracker.start(
      2,
      () => bTaps++,
      () => bLongs++,
    )
    vi.advanceTimersByTime(500)
    // Both pointers held: each has given its ten, its repeats still to come.
    expect(aLongs).toBe(1)
    expect(bLongs).toBe(1)
    tracker.end(1)
    tracker.end(2)
    vi.advanceTimersByTime(1000)
    expect(aTaps).toBe(0)
    expect(bTaps).toBe(0)
    // Ending one pointer stops only its own repeats.
    expect(aLongs).toBe(1)
    expect(bLongs).toBe(1)
  })
  it('replaces the press a pointer already had', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let aTaps = 0
    let bTaps = 0
    tracker.start(
      1,
      () => aTaps++,
      () => {},
    )
    vi.advanceTimersByTime(300)
    // A second press on the same pointer replaces the first before it ended.
    tracker.start(
      1,
      () => bTaps++,
      () => {},
    )
    vi.advanceTimersByTime(100)
    tracker.end(1)
    expect(aTaps).toBe(0)
    expect(bTaps).toBe(1)
  })
  it('gives up every press when the table closes', () => {
    vi.useFakeTimers()
    const tracker = longPressTracker(500)
    let longs = 0
    tracker.start(
      1,
      () => {},
      () => longs++,
    )
    tracker.stopAll()
    vi.advanceTimersByTime(2000)
    expect(longs).toBe(0)
  })
})

describe('the numbers that read the same upside down', () => {
  it('underlines 6 and 9 and nothing else', () => {
    expect(needsUnderline(6)).toBe(true)
    expect(needsUnderline(9)).toBe(true)
    expect(needsUnderline(5)).toBe(false)
    expect(needsUnderline(16)).toBe(false)
    expect(needsUnderline(96)).toBe(false)
  })
})

describe('low life', () => {
  it('warns on a tile below ten life, and not on an out one', () => {
    expect(isLowLife({ life: 9, out: false })).toBe(true)
    expect(isLowLife({ life: 10, out: false })).toBe(false)
    expect(isLowLife({ life: 0, out: false })).toBe(true)
    expect(isLowLife({ life: 5, out: true })).toBe(false)
  })
})

describe('the history words', () => {
  it('reads what happened without the number, which sits apart at the row end', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    const hurt = changeDamage(game, 0, 1, 0, 3)
    expect(eventWords(hurt.history[0]!, game.seats)).toBe('Commander damage from Kozilek, the Great Distortion')
    const lowered = changeLife(game, 1, -5)
    expect(eventWords(lowered.history[0]!, game.seats)).toBe('Life')
    const poisoned = changePoison(game, 1, 1)
    expect(eventWords(poisoned.history[0]!, game.seats)).toBe('Poison')
    const taxed = changeTax(game, 0, 0, 2)
    expect(eventWords(taxed.history[0]!, game.seats)).toBe('Commander tax')
    const counted = changeCounter(addCounter(game, 0, 'treasure'), 0, 'treasure', 3)
    // The counter's own word, as the counter is named everywhere.
    expect(eventWords(counted.history[counted.history.length - 1]!, game.seats)).toBe('treasure')
    const out = setOut(game, 1, true)
    expect(eventWords(out.history[0]!, game.seats)).toBe('Out')
    const back = setOut(out, 1, false)
    expect(eventWords(back.history[back.history.length - 1]!, game.seats)).toBe('Back in')
    const turnEvent = advanceTurn(game)
    expect(eventWords(turnEvent.history[0]!, game.seats)).toBe('Turn 1')
  })
})

describe('the history turn blocks', () => {
  it('groups the changes by their turn, oldest first, the turn events opening the blocks', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    const hurt = changeDamage(game, 0, 1, 0, 3)
    const lowered = changeLife(hurt, 1, -5)
    // A two-seat table: the first pass keeps turn 1, the second rounds to it and steps to turn 2.
    let turned = advanceTurn(lowered)
    turned = advanceTurn(turned)
    const after = changeLife(turned, 0, -1)
    const turns = historyTurns(after.history)
    expect(turns.map((t) => t.turn)).toEqual([1, 2])
    expect(turns[0]?.events).toHaveLength(2)
    expect(turns[0]?.events[0]).toMatchObject({ what: 'damage', seat: 0 })
    expect(turns[0]?.events[1]).toMatchObject({ what: 'life', seat: 1 })
    expect(turns[1]?.events).toHaveLength(1)
    expect(turns[1]?.events[0]).toMatchObject({ what: 'life', seat: 0 })
  })
  it('puts the changes before the first turn event into the Turn 1 block', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    const hurt = changeDamage(game, 0, 1, 0, 3)
    const turns = historyTurns(hurt.history)
    expect(turns).toHaveLength(1)
    expect(turns[0]?.turn).toBe(1)
    expect(turns[0]?.events).toHaveLength(1)
  })
  it('keeps the block of the turn a player went out on, the Out a row of it', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    let turned = changeLife(game, 1, -5)
    turned = advanceTurn(turned)
    turned = advanceTurn(turned)
    turned = changeLife(turned, 0, -2)
    // Bren goes out on turn 2: the block of that turn stays, with the Out among its rows.
    const gone = setOut(turned, 1, true)
    const turns = historyTurns(gone.history)
    expect(turns.map((t) => t.turn)).toEqual([1, 2])
    expect(turns[0]?.events.map((e) => e.what)).toEqual(['life'])
    expect(turns[1]?.events.map((e) => e.what)).toEqual(['life', 'out'])
  })
})

describe('the hole\u2019s place in a tile', () => {
  // A 2 x 2 table on a 400 x 400 screen, as the grid draws it: 6 px of padding round and a 6 px
  // gap between, so every cell is 191 px and the screen's middle, the hole's centre, sits 3 px
  // (half the gap) past each cell's inner corner.
  const centre = { x: 200, y: 200 }
  const topLeft = { left: 6, top: 6, width: 191, height: 191 }
  const topRight = { left: 203, top: 6, width: 191, height: 191 }
  const bottomLeft = { left: 6, top: 203, width: 191, height: 191 }
  const bottomRight = { left: 203, top: 203, width: 191, height: 191 }

  it('puts the hole on the corner of the tile nearest the middle, in every turn', () => {
    // The top left tile reads the hole at its bottom right corner, 3 px past it into the gap;
    // each further turn carries the same physical corner round the tile's own corners.
    expect(holeInTile(topLeft, centre, 0)).toEqual({ x: 194, y: 194, w: 191, h: 191 })
    expect(holeInTile(topLeft, centre, 90)).toEqual({ x: 194, y: -3, w: 191, h: 191 })
    expect(holeInTile(topLeft, centre, 180)).toEqual({ x: -3, y: -3, w: 191, h: 191 })
    expect(holeInTile(topLeft, centre, 270)).toEqual({ x: -3, y: 194, w: 191, h: 191 })
  })
  it('puts the hole on the inner corner of every other tile too', () => {
    expect(holeInTile(topRight, centre, 0)).toEqual({ x: -3, y: 194, w: 191, h: 191 })
    expect(holeInTile(bottomLeft, centre, 0)).toEqual({ x: 194, y: -3, w: 191, h: 191 })
    expect(holeInTile(bottomRight, centre, 0)).toEqual({ x: -3, y: -3, w: 191, h: 191 })
  })
  it('swaps the tile\u2019s own size when it reads 90 or 270', () => {
    const wide = { left: 0, top: 0, width: 100, height: 200 }
    expect(holeInTile(wide, { x: 50, y: 100 }, 0)).toEqual({ x: 50, y: 100, w: 100, h: 200 })
    expect(holeInTile(wide, { x: 50, y: 100 }, 90)).toEqual({ x: 100, y: 50, w: 200, h: 100 })
    expect(holeInTile(wide, { x: 50, y: 100 }, 270)).toEqual({ x: 100, y: 50, w: 200, h: 100 })
  })
  it('puts a tile far from the middle outside it, so its mask cuts nothing', () => {
    // A cell three columns further right: the hole's centre lands far past its left edge.
    const far = { left: 613, top: 6, width: 191, height: 191 }
    const hole = holeInTile(far, centre, 0)
    expect(hole.x).toBeLessThan(0)
    expect(hole.w).toBe(191)
  })
})

describe('the badges a tile shows', () => {
  it('lists the damage received, then each mana colour on, then the counters turned on', () => {
    let game = newGame('commander', 40, 'two-facing', seats)
    game = changeDamage(game, 0, 1, 0, 3)
    // Switch G on then W: the seat keeps its colours in MANA_COLORS order, so W comes before G.
    game = setPool(setPool(game, 0, 'G', true), 0, 'W', true)
    game = addCounter(game, 0, 'treasure')
    // Dana received 3 from Bren, holds W and G on, and carries treasure: damage, then the two pool
    // colours in order, then the counter.
    expect(seatBadges(game.seats, 0, 'none')).toEqual([
      { kind: 'damage', from: 1, commander: 0 },
      { kind: 'pool', color: 'W' },
      { kind: 'pool', color: 'G' },
      { kind: 'counter', counter: 'treasure' },
    ])
  })
  it('shows a counter badge at zero but no damage badge at zero and no pool badge while none is on', () => {
    const game = addCounter(newGame('commander', 40, 'two-facing', seats), 0, 'treasure')
    // A counter the seat carries shows even at zero; damage shows only above zero, and a pool
    // colour shows only while its switch is on.
    expect(seatBadges(game.seats, 0, 'none')).toEqual([{ kind: 'counter', counter: 'treasure' }])
  })
  it('shows a pool colour badge while its switch is on, even at zero mana', () => {
    const game = setPool(newGame('commander', 40, 'two-facing', seats), 0, 'G', true)
    expect(seatBadges(game.seats, 0, 'none')).toEqual([{ kind: 'pool', color: 'G' }])
  })
  it('names a pool colour badge as its colour word with "mana"', () => {
    const game = setPool(newGame('commander', 40, 'two-facing', seats), 0, 'G', true)
    const dana = game.seats[0]
    expect(dana && selName(dana, game.seats, { kind: 'pool', color: 'G' })).toBe('Green mana')
  })
  it('shows one badge per commander dealt damage to, a watched one at zero, and partners as two', () => {
    const partners: NewSeat[] = [
      { who: null, name: 'dana', colour: 'slate', art: null, deck: null, commanders: [] },
      { who: null, name: 'Bren', colour: 'crimson', art: null, deck: null, commanders: ['Kozilek', 'Emrakul'] },
    ]
    // Bren's second commander watched at zero: one badge, and only that one.
    let game = setWatch(newGame('commander', 40, 'two-facing', partners), 0, 1, 1, true)
    expect(seatBadges(game.seats, 0, 'none')).toEqual([{ kind: 'damage', from: 1, commander: 1 }])
    // Damage dealt to a commander shows its badge even unwatched, one per commander: partners sit
    // two badges apart, each worth its own damage.
    game = changeDamage(game, 0, 1, 0, 3)
    game = changeDamage(game, 0, 1, 1, 5)
    expect(seatBadges(game.seats, 0, 'none')).toEqual([
      { kind: 'damage', from: 1, commander: 0 },
      { kind: 'damage', from: 1, commander: 1 },
    ])
    const dana = game.seats[0]
    expect(dana?.damage).toEqual([[], [3, 5]])
    expect(dana && selValue(dana, { kind: 'damage', from: 1, commander: 0 })).toBe(3)
    expect(dana && selValue(dana, { kind: 'damage', from: 1, commander: 1 })).toBe(5)
  })
  it('names a damage badge after the dealing commander, or the seat when it leads with none', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    const dana = game.seats[0]
    // Bren leads with Kozilek: his damage badge names him.
    expect(dana && selName(dana, game.seats, { kind: 'damage', from: 1, commander: 0 })).toBe(
      'Kozilek, the Great Distortion',
    )
    // Dana leads with none: her damage names the seat itself.
    expect(dana && selName(dana, game.seats, { kind: 'damage', from: 0, commander: 0 })).toBe('dana')
  })
})

describe('a popover step on each kind', () => {
  it('steps a counter, a pool colour, and commander damage', () => {
    const game = addCounter(newGame('commander', 40, 'two-facing', seats), 0, 'treasure')
    // A counter steps through the counter it carries.
    const counter = stepSel(game, 0, { kind: 'counter', counter: 'treasure' }, 1)
    const first = counter.seats[0]
    expect(first && selValue(first, { kind: 'counter', counter: 'treasure' })).toBe(1)
    // A pool colour steps through the pool.
    const mana = stepSel(game, 0, { kind: 'pool', color: 'W' }, 1)
    expect(mana.seats[0]?.mana.W).toBe(1)
    // Commander damage steps through the dealing seat's commander, and takes the life too.
    const damage = stepSel(game, 0, { kind: 'damage', from: 1, commander: 0 }, 3)
    expect(damage.seats[0]?.damage).toEqual([[], [3]])
    expect(damage.seats[0]?.life).toBe(37)
    expect(damage.history[damage.history.length - 1]).toMatchObject({ what: 'damage', delta: 3, from: 1 })
  })
})

describe('Restart keeps the counters and the turn time', () => {
  it('puts the counters off the tiles and the turn time to 0, stored', () => {
    stubStorage()
    let game = newGame('commander', 40, 'two-facing', seats)
    game = changePoison(game, 1, 4)
    game = changeCounter(addCounter(game, 1, 'treasure'), 1, 'treasure', 3)
    game = setPool(game, 1, 'G', true)
    game = setWatch(game, 1, 0, 0, true)
    game = {
      ...game,
      seats: game.seats.map((s, i) => (i === 1 ? { ...s, time_ms: 9000 } : s)),
    }
    const next = restartGame(dana, game)
    expect(next.seats[1]?.counters).toEqual([])
    expect(next.seats[1]?.pool).toEqual([])
    expect(next.seats[1]?.watch).toEqual([])
    expect(next.seats[1]?.mana).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })
    expect(next.seats[1]?.time_ms).toBe(0)
    expect(loadGame(dana, next.id)?.seats[1]?.time_ms).toBe(0)
  })
})

describe('a movement turned with its box', () => {
  it('leaves a box that stands straight alone', () => {
    expect(turnedMovement(3, 4, 0)).toEqual({ dx: 3, dy: 4 })
  })
  it('reads the screen\u2019s x as the box\u2019s y at 90', () => {
    expect(turnedMovement(3, 4, 90)).toEqual({ dx: 4, dy: -3 })
    expect(turnedMovement(5, 0, 90)).toEqual({ dx: 0, dy: -5 })
  })
  it('flips both axes at 180', () => {
    expect(turnedMovement(3, 4, 180)).toEqual({ dx: -3, dy: -4 })
  })
  it('reads the minus of the screen\u2019s x as the box\u2019s y at 270', () => {
    expect(turnedMovement(3, 4, 270)).toEqual({ dx: -4, dy: 3 })
    expect(turnedMovement(0, 5, 270)).toEqual({ dx: -5, dy: 0 })
  })
})

describe('the life tick', () => {
  it('ticks up on a gain and down on a loss, and not on no change', () => {
    expect(tickDirection(20, 23)).toBe('up')
    expect(tickDirection(20, 18)).toBe('down')
    expect(tickDirection(20, 20)).toBeNull()
  })
  it('plays at most one tick every 120 ms while a hold repeats', () => {
    // The first tick always plays; then at most one every 120 ms.
    expect(canTick(1000, 0)).toBe(true)
    expect(canTick(1000, 900)).toBe(false)
    expect(canTick(1000, 880)).toBe(true)
  })
  it('plays a tick only for a change the throttle allows', () => {
    expect(shouldTickLife(20, 23, 1000, 880)).toBe(true)
    expect(shouldTickLife(20, 20, 1000, 0)).toBe(false)
    expect(shouldTickLife(20, 23, 1000, 950)).toBe(false)
  })
})

describe('the opening roll counts up', () => {
  it('starts at 1 and ends on the real roll', () => {
    expect(rollUp(17, 0)).toBe(1)
    expect(rollUp(17, 1)).toBe(17)
    expect(rollUp(1, 0.5)).toBe(1)
    expect(rollUp(17, 0.5)).toBe(9)
  })
  it('keys the seen opening by the game, so a reload shows the rolls still', () => {
    expect(openingSeenKey('abc')).toContain('abc')
    expect(openingSeenKey('abc')).not.toBe(openingSeenKey('abd'))
  })
})

describe('the counters of a commander game', () => {
  const table: NewSeat[] = [
    { who: null, name: 'dana', colour: 'slate', art: null, deck: null, commanders: [] },
    { who: null, name: 'Bren', colour: 'crimson', art: null, deck: null, commanders: ['Tymna, the Weaver', 'Kraum'] },
    { who: null, name: 'Cleo', colour: 'slate', art: null, deck: null, commanders: ['Krenko, Mob Boss'] },
  ]
  it('show a disc for every commander across the table from the start, and none in another format', () => {
    const game = newGame('commander', 40, 'three-end', table)
    expect(seatBadges(game.seats, 0, 'commander')).toEqual([
      { kind: 'damage', from: 1, commander: 0 },
      { kind: 'damage', from: 1, commander: 1 },
      { kind: 'damage', from: 2, commander: 0 },
    ])
    expect(seatBadges(game.seats, 0, 'standard')).toEqual([])
  })
  it('name the player whose commander it is, and each of two', () => {
    const game = newGame('commander', 40, 'three-end', table)
    expect(damageName(game.seats, 2, 0)).toBe('Cleo\u2019s commander')
    expect(damageName(game.seats, 1, 0)).toBe('Tymna')
    expect(damageName(game.seats, 1, 1)).toBe('Kraum')
  })
  it('go on at 1, a tax with two commanders and commander damage at 0', () => {
    const game = newGame('commander', 40, 'three-end', table)
    expect(addAtOne(game, 0, { kind: 'counter', counter: 'poison' }).seats[0]?.poison).toBe(1)
    expect(addAtOne(game, 0, { kind: 'counter', counter: 'tax' }).seats[0]?.tax[0]).toBe(1)
    expect(addAtOne(game, 1, { kind: 'counter', counter: 'tax' }).seats[1]?.tax).toEqual([0, 0])
    expect(addAtOne(game, 0, { kind: 'pool', color: 'R' }).seats[0]).toMatchObject({ pool: ['R'], mana: { R: 1 } })
    const named = addAtOne(game, 0, { kind: 'counter', counter: 'custom' }, 'Storm')
    expect(named.seats[0]?.counters).toEqual([{ kind: 'custom', name: 'Storm', value: 1 }])
    // Without a name there is nothing to add.
    expect(addAtOne(game, 0, { kind: 'counter', counter: 'custom' })).toBe(game)
    const watched = addAtOne(game, 0, { kind: 'damage', from: 2, commander: 0 })
    expect(watched.seats[0]).toMatchObject({ watch: ['2-0'], life: 40 })
  })
  it('come off with what they held', () => {
    const sel = { kind: 'counter', counter: 'poison' } as const
    const game = addAtOne(newGame('commander', 40, 'three-end', table), 0, sel)
    expect(takeOff(game, 0, sel).seats[0]).toMatchObject({ poison: 0, counters: [] })
  })
})

describe('the running change', () => {
  it('starts from the life before the first change, whatever moved it', () => {
    const before = newGame('commander', 40, 'two-facing', seats)
    const tapped = changeLife(before, 0, -1)
    const first = changeStarts({}, before, tapped)
    expect(first).toEqual({ starts: { 0: 40 }, moved: [0] })
    // Commander damage takes the life with it, so it counts in the same change.
    const hit = changeDamage(tapped, 0, 1, 0, 2)
    expect(changeStarts(first.starts, tapped, hit)).toEqual({ starts: { 0: 40 }, moved: [0] })
    expect(hit.seats[0]?.life).toBe(37)
    // A counter moves no life.
    expect(changeStarts({}, hit, changePoison(hit, 0, 1)).moved).toEqual([])
  })
})

describe('why a seat is out', () => {
  it('names poison, the commander\u2019s player and a forfeit, and leaves life unsaid', () => {
    const game = newGame('commander', 40, 'two-facing', seats)
    const poisoned = changePoison(game, 0, 10)
    expect(outReason(poisoned.seats[0]!, poisoned.seats)).toBe('Ten poison')
    const hit = changeDamage(game, 0, 1, 0, 21)
    expect(outReason(hit.seats[0]!, hit.seats)).toBe('21 from Bren')
    expect(outReason({ ...game.seats[0]!, out: true, out_by: 'forfeit' }, game.seats)).toBe('Forfeit')
    expect(outReason({ ...game.seats[0]!, out: true, out_by: 'life' }, game.seats)).toBe('')
  })
})

describe('keyClick', () => {
  it('counts a key or screen reader click, and never a finger tap Chrome gives a count of 0', () => {
    expect(keyClick({ detail: 0, pointerType: '' })).toBe(true)
    expect(keyClick({ detail: 0 })).toBe(true)
    expect(keyClick({ detail: 0, pointerType: 'touch' })).toBe(false)
    expect(keyClick({ detail: 1, pointerType: 'touch' })).toBe(false)
    expect(keyClick({ detail: 1 })).toBe(false)
  })
})

describe("a tile's corners", () => {
  const size = { w: 400, h: 800 }
  const screen = [30, 30, 40, 40]

  it('follow the screen where the tile sits in its corners, less the gap', () => {
    // The top left of four: its top left corner is the screen's.
    expect(tileCorners({ left: 6, top: 6, width: 191, height: 391 }, size, 0, screen)).toEqual([24, null, null, null])
  })

  it('turn with the tile', () => {
    // A tile across the bottom, turned upside down: the screen's bottom corners are its own top ones.
    expect(tileCorners({ left: 6, top: 600, width: 388, height: 194 }, size, 180, screen)).toEqual([34, 34, null, null])
    // A tile down the left side, turned 90: its own foot lies along the screen's left edge.
    expect(tileCorners({ left: 6, top: 6, width: 191, height: 788 }, size, 90, screen)).toEqual([null, null, 34, 24])
  })

  it('keep the card radius on a square screen and away from the edges', () => {
    expect(tileCorners({ left: 6, top: 6, width: 191, height: 391 }, size, 0, [0, 0, 0, 0])).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect(tileCorners({ left: 100, top: 100, width: 100, height: 100 }, size, 0, screen)).toEqual([
      null,
      null,
      null,
      null,
    ])
  })
})

describe('leaveWay', () => {
  it('steps back over the entry when its state carries the Games mark', () => {
    expect(leaveWay({ fromGames: true })).toBe('back')
  })
  it('replaces the entry when the mark is absent or not true', () => {
    expect(leaveWay({})).toBe('replace')
    expect(leaveWay({ fromGames: false })).toBe('replace')
  })
  it('replaces the entry when there is no state', () => {
    expect(leaveWay(null)).toBe('replace')
    expect(leaveWay(undefined)).toBe('replace')
  })
  it('replaces the entry on a state of another shape', () => {
    expect(leaveWay({ tab: 'history' })).toBe('replace')
    expect(leaveWay('games')).toBe('replace')
  })
})
