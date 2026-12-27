/** The games on the device: every game the user hosts, kept in localStorage under the user's id,
 * each with what the server knows of it. The table itself reads these; a finished game is sent to
 * the server to be kept, and one that cannot be reached waits on the device. Pure data and
 * functions, beside the seat layouts as data. */

import { useQuery } from '@tanstack/react-query'

import { ApiError, api, errorText } from '@/lib/api'
import { PLAYER_COLOURS, type PlayerColour, type SeatColour } from '@/lib/players'

/** The formats a game may hold, as the New game screen offers them. */
export const FORMATS: readonly { value: GameFormat; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
]

export type GameFormat = 'none' | 'commander' | 'standard'

/** The label of a format, for a line that names a stored game. */
export function formatLabel(format: GameFormat): string {
  return FORMATS.find((f) => f.value === format)?.label ?? format
}

/** A seat's commanders as one name, partners joined with " & ", and nothing for a seat that leads
 * with none. This is what a played deck shows as, never the deck's name. */
export function commanderText(commanders: readonly string[]): string {
  return commanders.join(' & ')
}

/** Who sits a seat: an account user, or a guest, known only by the name on the seat and only for this
 * game. A seat nobody has claimed yet holds none. */
export type SeatWho = { kind: 'user'; id: number } | { kind: 'guest' }

/** How a seat's tile reads: from its own player's edge, or from one edge of the screen, as the
 * New game screen's facing buttons choose. Games stored with the old switch load `true` as 0 and
 * nothing as `'own'`. */
export type GameFacing = 'own' | 0 | 90 | 180 | 270

/** The turn a tile takes: the facing the game chose, or its own layout turn when it reads from its
 * player's edge. */
export function facingRotate(facing: GameFacing | undefined, own: 0 | 90 | 180 | 270): 0 | 90 | 180 | 270 {
  return facing !== undefined && facing !== 'own' ? facing : own
}

/** The counter kinds a seat may carry, in the order the Counters grid shows them. */
export const COUNTER_KINDS = [
  'poison',
  'tax',
  'energy',
  'experience',
  'rad',
  'treasure',
  'food',
  'clue',
  'blood',
  'oil',
  'acorn',
  'shield',
  'stun',
  'custom',
] as const

export type CounterKind = (typeof COUNTER_KINDS)[number]

/** One counter a seat carries: its kind, the custom one's name, and its value. Poison and tax sit
 * here too, so the tile and the kept game show every counter in use; their values stay with the
 * seat's poison and tax fields, which the rules and the history read. */
export interface SeatCounter {
  kind: CounterKind
  /** The custom counter's name, 1 to 16 characters; empty for every other kind. */
  name: string
  value: number
}

/** The most characters a seat's custom counter's name holds; the server keeps the same limit. */
export const CUSTOM_NAME_MAX = 16

/** The Counters grid's name of a counter kind; the history uses the kind's own word. */
export const COUNTER_LABELS: Record<CounterKind, string> = {
  poison: 'Poison',
  tax: 'Commander tax',
  energy: 'Energy',
  experience: 'Experience',
  rad: 'Rad',
  treasure: 'Treasure',
  food: 'Food',
  clue: 'Clue',
  blood: 'Blood',
  oil: 'Oil',
  acorn: 'Acorn',
  shield: 'Shield',
  stun: 'Stun',
  custom: 'Custom',
}

/** The word a counter event carries in the history: the custom one's name, else its kind. */
export function counterWord(kind: CounterKind, name?: string): string {
  if (kind !== 'custom') return kind
  return name !== undefined && name !== '' ? name : 'custom'
}

/** Puts the poison and tax entries' values back to the seat's poison and tax fields, the one
 * place the two stay in step. */
function syncCounters(counters: SeatCounter[], poison: number, tax: readonly number[]): SeatCounter[] {
  let ti = 0
  return counters.map((c) => {
    if (c.kind === 'poison') return { ...c, value: poison }
    if (c.kind === 'tax') return { ...c, value: tax[ti++] ?? 0 }
    return c
  })
}

/** Whether a stored counter is the shape a seat keeps: a known kind, a name string and a number
 * value. */
function okCounter(c: unknown): c is SeatCounter {
  if (typeof c !== 'object' || c === null) return false
  const v = c as SeatCounter
  return (
    typeof v.kind === 'string' &&
    (COUNTER_KINDS as readonly string[]).includes(v.kind) &&
    typeof v.name === 'string' &&
    typeof v.value === 'number'
  )
}

/** One seat's mana pool, by colour: white, blue, black, red, green and colourless. */
export interface ManaPool {
  W: number
  U: number
  B: number
  R: number
  G: number
  C: number
}

/** The six mana colours, in the order the drawer shows them. */
export const MANA_COLORS = ['W', 'U', 'B', 'R', 'G', 'C'] as const

export type ManaColor = (typeof MANA_COLORS)[number]

/** The Counters grid's word for each mana colour, so a badge or switch can name its own colour. */
export const MANA_LABELS: Record<ManaColor, string> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colourless',
}

/** A mana pool with every colour at zero. */
export function zeroMana(): ManaPool {
  return { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }
}

/** How a seat went out: by the rules (life, poison or commander damage) or by forfeit. */
export type OutBy = 'life' | 'poison' | 'damage' | 'forfeit'

/** One seat at the table. The seats sit in seat order, clockwise round the table. */
export interface Seat {
  /** Who sits it: an account user or a guest, or none while the seat is unclaimed. */
  who: SeatWho | null
  name: string
  /** A guest wears the colour their name gives; a user is slate. A key or
   * a #rrggbb hex. */
  colour: SeatColour
  /** The panel's art, through `/img`; null for none. */
  art: string | null
  /** The deck the seat plays; null for a guest, who leads with their own commander. */
  deck: { id: number; name: string } | null
  /** The commanders the seat leads with, by name; empty for none. Partners sit apart. */
  commanders: string[]
  life: number
  poison: number
  /** The commander tax, one number per commander, counted in twos by the drawer. */
  tax: number[]
  /** Whether the seat is out; only a tap on Out takes it back. */
  out: boolean
  /** How the seat went out; null while the seat is in. */
  out_by: OutBy | null
  mana: ManaPool
  /** The mana colours switched on for this seat, always in `MANA_COLORS` order: each one shows as
   * its own badge on the tile, at zero as its faint symbol. A stored seat without the field, or
   * with the old `true` or `false`, starts with none, unless it already holds mana of a colour
   * above 0, which it had that colour for. */
  pool: ManaColor[]
  /** The commanders whose damage is watched: each as `` `${from}-${commander}` ``, the dealing
   * seat's index then its commander's index. A watched commander shows as its own damage badge on
   * the tile, at zero as readily as above it. A seat starts with none. */
  watch: string[]
  /** The commander damage received: by the dealing seat's index, then that seat's commander
   * index. */
  damage: number[][]
  /** The counters the seat carries, in the order they were added: poison and tax among them,
   * their values kept with the poison and tax fields. A seat starts with none: a counter is on the
   * tile only once its player enables one in the Profile settings panel. */
  counters: SeatCounter[]
  /** The time the seat has spent on its turns, in ms, counted while it is the active seat. */
  time_ms: number
}

/** What a history event is about. */
export type GameEventWhat = 'life' | 'poison' | 'tax' | 'damage' | 'out' | 'turn' | 'counter'

/** One change the table made, kept newest last. */
export interface GameEvent {
  /** When it happened, in ms. */
  at: number
  /** The turn the game was on. */
  turn: number
  /** The seat the event is about; null for a turn. */
  seat: number | null
  what: GameEventWhat
  /** The change that was applied; for `out`, 1 when the seat went out and 0 when it came back. */
  delta: number
  /** For damage: the seat the damage came from. For a turn: the seat the turn passed from. */
  from?: number
  /** For tax and damage: the commander's index among the commanders involved. */
  commander?: number
  /** For a counter event: the counter's kind. */
  counter?: CounterKind
  /** For a custom counter event: its name at the time, for the history's word. */
  name?: string
  /** For an out event that brings a seat back: the reason it was out, so Undo puts it back. */
  out_by?: OutBy
}

/** The opening high roll a new game waits on: every seat's roll and the seat holding the highest
 * alone. It is kept with the game, so a reload shows the same rolls, and put away once the game
 * has started. */
export interface GameOpening {
  rolls: number[]
  winner: number
}

/** One die roll, 1 to `sides`, from an injected random function (Math.random by default). */
export function rollDie(sides: number, rand: () => number = Math.random): number {
  return Math.floor(rand() * sides) + 1
}

/** The seat indexes holding the highest roll: every one of them, so ties are all found and can
 * roll again. */
export function highRollWinners(rolls: readonly number[]): number[] {
  let best = rolls[0] ?? 0
  for (const r of rolls) if (r > best) best = r
  return rolls.flatMap((r, i) => (r === best ? [i] : []))
}

/** Rolls `count` d20s until one seat holds the highest roll alone; the tied seats roll again and
 * keep their new rolls. */
export function rollHigh(count: number, rand: () => number = Math.random): GameOpening {
  const rolls: number[] = []
  for (let i = 0; i < count; i++) rolls.push(rollDie(20, rand))
  let winners = highRollWinners(rolls)
  while (winners.length > 1) {
    for (const i of winners) rolls[i] = rollDie(20, rand)
    winners = highRollWinners(rolls)
  }
  return { rolls, winner: winners[0] ?? 0 }
}

export interface Game {
  /** A random id, made when the game starts. */
  id: string
  format: GameFormat
  starting_life: number
  /** A key of LAYOUTS. */
  layout: string
  /** When the game started, in ms. */
  started_at: number
  /** When the game last changed, in ms; games stored before the kept entry carried it. What the
   * sender goes by now is the stored entry's `changed`. */
  updated_at?: number
  /** The turn the game is on; it starts at 1. */
  turn: number
  /** The seat whose turn it is; the opening high roll's winner starts it. Games stored before
   * this was kept load with 0. */
  active: number
  /** The seat that started the game: the opening high roll's winner. The turn counts each time a
   * pass steps onto or over it, on the seats walked from the active one to the next not out.
   * Games stored before this was kept load with `active`. */
  first: number
  /** The opening high roll waiting for one tap on the table's play button, or null once the game
   * is playing. Games stored before this was kept load with null. */
  opening: GameOpening | null
  /** Whether the game is playing: the clock runs and life changes once the play button has been
   * tapped. Games stored before this was kept load with true. */
  playing: boolean
  /** The seat holding the Monarch marker, or none. One holder at a time. */
  monarch: number | null
  /** The seat holding the Initiative marker, or none. One holder at a time. */
  initiative: number | null
  /** How every tile reads: from its own player's edge (`'own'`, the default), or from one edge of
   * the screen, as the New game screen's facing buttons choose. Games stored before this was kept
   * load with the old switch's `true` as 0 and nothing as `'own'`. */
  facing?: GameFacing
  /** When the active seat's turn clock started, in ms, while the table is open; 0 while the
   * clock is stopped (the table closed or the page hidden), and no time is counted then. Games
   * stored before this was kept load with 0. */
  turn_since: number
  /** The seats, in seat order. */
  seats: Seat[]
  /** What the table has done, oldest first. Mana changes are not kept. */
  history: GameEvent[]
}

/** A seat as the New game screen builds it: the counters start fresh in `newGame`. */
export type NewSeat = Omit<
  Seat,
  'life' | 'poison' | 'tax' | 'out' | 'out_by' | 'mana' | 'pool' | 'watch' | 'damage' | 'counters' | 'time_ms'
>

/** The life a format starts at: commander 40, standard 20, none 20. */
export function startingLife(format: GameFormat): number {
  return format === 'commander' ? 40 : 20
}

/** Builds a game from what the New game screen chose; the seats come in seat order and each
 * starts at the given life, with every counter fresh. The opening high roll runs at once: its
 * result waits in `opening`, and the winner is the seat that starts, until one tap on the table's
 * play button starts the game. */
/** A random version 4 UUID. `crypto.randomUUID` exists only on https and localhost; the dev
 * server opened by its host name over plain http has only `getRandomValues`, so the id is built
 * from it there. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export function newGame(
  format: GameFormat,
  startingLife: number,
  layout: string,
  seats: readonly NewSeat[],
  startedAt: number = Date.now(),
): Game {
  const opening = rollHigh(seats.length)
  return {
    id: newId(),
    format,
    starting_life: startingLife,
    layout,
    started_at: startedAt,
    turn: 1,
    active: opening.winner,
    first: opening.winner,
    opening,
    playing: false,
    monarch: null,
    initiative: null,
    turn_since: 0,
    seats: seats.map((s) => ({
      ...s,
      life: startingLife,
      poison: 0,
      tax: s.commanders.map(() => 0),
      out: false,
      out_by: null,
      mana: zeroMana(),
      pool: [],
      watch: [],
      damage: [],
      counters: [],
      time_ms: 0,
    })),
    history: [],
  }
}

/** Starts the game from the opening's wait: `playing` turns true, the opening is put away, the
 * clock starts on turn 1 with the high roll's winner, and the seats stay as they were. A game
 * already playing comes back as it is. The game given is never touched. */
export function startGame(game: Game, at: number = Date.now()): Game {
  if (game.playing) return game
  const winner = game.opening?.winner ?? game.first
  return {
    ...game,
    playing: true,
    opening: null,
    started_at: at,
    turn: 1,
    active: winner,
    first: winner,
    turn_since: at,
  }
}
/** The colours dealt to a table's tiles when the game starts: `count` distinct colours from the
 * eight, dealt from an injected random function (Math.random by default). A guest's own
 * colour is not used for tiles. */
export function pickDistinctColours(count: number, rand: () => number = Math.random): PlayerColour[] {
  const pool = PLAYER_COLOURS.map((c) => c.key)
  // A shuffle of the pool, taking the first `count`; no two tiles at a table share a colour.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const a = pool[i]
    const b = pool[j]
    if (a === undefined || b === undefined) continue
    pool[i] = b
    pool[j] = a
  }
  return pool.slice(0, Math.max(0, Math.min(count, pool.length)))
}
/** The seats a new game opens with: every seat unclaimed, named by its seat number, with the
 * colour dealt to it and no deck, no commanders and no art. */
export function unclaimedSeats(count: number, colours: readonly PlayerColour[]): NewSeat[] {
  return Array.from({ length: count }, (_, i) => ({
    who: null,
    name: `Player ${i + 1}`,
    colour: colours[i] ?? 'slate',
    art: null,
    deck: null,
    commanders: [],
  }))
}

/** The seat a claim gives: who sits it, the name shown, the deck and commanders it brings, and the
 * art. A guest's colour travels with it, taken only when no other seat wears it. */
export interface SeatClaim {
  who: SeatWho
  name: string
  deck: Seat['deck']
  commanders: string[]
  art: string | null
  /** The colour a guest brings; a seat keeps its dealt colour when another seat wears it. A key or
   * a #rrggbb hex. */
  colour?: SeatColour
}
/** A new game with one seat claimed by `claim`: its who, name, deck, commanders and art set, and a
 * guest's colour taken when no other seat wears it. The game given is never touched. */
export function claimSeat(game: Game, seat: number, claim: SeatClaim): Game {
  const current = game.seats[seat]
  if (!current) return game
  const taken = claim.colour !== undefined && game.seats.some((s, i) => i !== seat && s.colour === claim.colour)
  const seats = game.seats.map((s, i) =>
    i === seat
      ? {
          ...s,
          who: claim.who,
          name: claim.name,
          deck: claim.deck,
          commanders: claim.commanders,
          art: claim.art,
          colour: claim.colour !== undefined && !taken ? claim.colour : s.colour,
        }
      : s,
  )
  return { ...game, seats }
}
/** A new game with one seat put back to unclaimed: "Player N" by its seat number, and no who, deck,
 * commanders or art. The colour and the counters it carries stay. The game given is never touched. */
export function unclaimSeat(game: Game, seat: number): Game {
  const current = game.seats[seat]
  if (!current) return game
  const seats = game.seats.map((s, i) =>
    i === seat ? { ...s, who: null, name: `Player ${seat + 1}`, deck: null, commanders: [], art: null } : s,
  )
  return { ...game, seats }
}

const LIFE_MIN = -999
const LIFE_MAX = 999

/** Taps this close together, measured from the last one, are one running change: one event. */
const MERGE_MS = 1500

/** The poison that ends a seat, and the commander damage from one commander that does. */
const POISON_OUT = 10
export const COMMANDER_DAMAGE_OUT = 21

function clampLife(life: number): number {
  return Math.min(LIFE_MAX, Math.max(LIFE_MIN, life))
}

/** A new game with one seat's life changed by `delta`, never below -999 or above 999. Taps this
 * close together are one running change: one history event, not one per tap. The game given is
 * never touched. */
export function changeLife(game: Game, seat: number, delta: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current) return game
  const life = clampLife(current.life + delta)
  const applied = life - current.life
  if (applied === 0) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, life } : s))
  // The running change adds up: the tap joins the seat's own last life line within the window of
  // it, also when another seat's taps sit between. A line whose sum is 0 is dropped, so Undo has
  // nothing of it to give back.
  const at0 = game.history.findLastIndex((e) => e.what === 'life' && e.seat === seat)
  const line = at0 === -1 ? undefined : game.history[at0]
  let history: GameEvent[]
  if (line !== undefined && at - line.at < MERGE_MS) {
    const sum = line.delta + applied
    history =
      sum === 0
        ? game.history.filter((_, i) => i !== at0)
        : game.history.map((e, i) => (i === at0 ? { ...e, at, delta: sum } : e))
  } else {
    history = [...game.history, { at, turn: game.turn, seat, what: 'life' as const, delta: applied }]
  }
  return { ...game, seats, history }
}

/** A new game with one seat's life set to a typed `value`, clamped as taps are, kept as one life
 * change in the history and never merged into a running change. The game given is never touched. */
export function setLife(game: Game, seat: number, value: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current) return game
  const life = clampLife(value)
  if (life === current.life) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, life } : s))
  const history = [...game.history, { at, turn: game.turn, seat, what: 'life' as const, delta: life - current.life }]
  return { ...game, seats, history }
}

/** A new game with one counter changed by `delta`, never below 0, and the rules' Out applied. The
 * game given is never touched. */
export function changePoison(game: Game, seat: number, delta: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current) return game
  const poison = Math.max(0, current.poison + delta)
  const applied = poison - current.poison
  if (applied === 0) return game
  const seats = game.seats.map((s, i) =>
    i === seat ? { ...s, poison, counters: syncCounters(s.counters, poison, s.tax) } : s,
  )
  const history = [...game.history, { at, turn: game.turn, seat, what: 'poison' as const, delta: applied }]
  const next = { ...game, seats, history }
  // Only poison gained can end the seat: one revived at 10 stays in until it takes more.
  return applied > 0 && poison >= POISON_OUT ? markOut(next, seat, 'poison', at) : next
}

/** A new game with one commander's tax changed by `delta` (the drawer steps it in twos), never
 * below 0. The game given is never touched. */
export function changeTax(game: Game, seat: number, commander: number, delta: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current) return game
  // Tax counts one per commander; a seat that somehow has too few starts at zero.
  const tax = [...current.tax]
  while (tax.length <= Math.max(commander, current.commanders.length - 1)) tax.push(0)
  const next = Math.max(0, (tax[commander] ?? 0) + delta)
  const applied = next - (tax[commander] ?? 0)
  if (applied === 0) return game
  tax[commander] = next
  const seats = game.seats.map((s, i) =>
    i === seat ? { ...s, tax: [...tax], counters: syncCounters(s.counters, s.poison, tax) } : s,
  )
  const history = [...game.history, { at, turn: game.turn, seat, what: 'tax' as const, delta: applied, commander }]
  return { ...game, seats, history }
}

/** A new game with a counter added to a seat at 0: poison, one tax per commander and one for a
 * seat that leads with none, or the kind with the custom one's name (1 to 16 characters). A counter
 * the seat already carries leaves the game as it is. Not history. The game given is never
 * touched. */
export function addCounter(game: Game, seat: number, kind: CounterKind, name = ''): Game {
  const current = game.seats[seat]
  if (!current) return game
  const trimmed = name.trim()
  if (kind === 'custom' && (trimmed === '' || trimmed.length > CUSTOM_NAME_MAX)) return game
  if (current.counters.some((c) => c.kind === kind)) return game
  const added: SeatCounter[] =
    kind === 'tax'
      ? // Tax counts one per commander, and a seat that leads with none counts as one, so the
        // tax switch is available at every seat.
        Array.from({ length: Math.max(1, current.commanders.length) }, () => ({
          kind: 'tax' as const,
          name: '',
          value: 0,
        }))
      : [{ kind, name: kind === 'custom' ? trimmed : '', value: 0 }]
  const counters = [...current.counters, ...added]
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, counters } : s))
  return { ...game, seats }
}

/** A new game with a counter taken off a seat: poison and tax go back to 0 with it, and the
 * others lose their value. Not history; the panel asks first when a value would be lost. The
 * game given is never touched. */
export function removeCounter(game: Game, seat: number, kind: CounterKind): Game {
  const current = game.seats[seat]
  if (!current || !current.counters.some((c) => c.kind === kind)) return game
  const counters = current.counters.filter((c) => c.kind !== kind)
  const poison = kind === 'poison' ? 0 : current.poison
  // The tax entries reset with as many zeroes as the seat's tax has, one at least, matching what
  // addCounter adds.
  const tax = kind === 'tax' ? Array.from({ length: Math.max(1, current.commanders.length) }, () => 0) : current.tax
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, counters, poison, tax } : s))
  return { ...game, seats }
}

/** A new game with one of a seat's counters changed by `delta`, never below 0, as a history event
 * of its own and undoable as every other change is. Poison and tax keep their own rules and go
 * through changePoison and changeTax; a counter the seat does not carry leaves the game as it is.
 * The game given is never touched. */
export function changeCounter(
  game: Game,
  seat: number,
  kind: CounterKind,
  delta: number,
  at: number = Date.now(),
): Game {
  const current = game.seats[seat]
  if (!current || delta === 0 || kind === 'poison' || kind === 'tax') return game
  const had = current.counters.find((c) => c.kind === kind)
  if (!had) return game
  const value = Math.max(0, had.value + delta)
  if (value === had.value) return game
  const counters = current.counters.map((c) => (c.kind === kind ? { ...c, value } : c))
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, counters } : s))
  const history = [
    ...game.history,
    {
      at,
      turn: game.turn,
      seat,
      what: 'counter' as const,
      delta: value - had.value,
      counter: kind,
      name: kind === 'custom' ? had.name : undefined,
    },
  ]
  return { ...game, seats, history }
}

/** A new game with `delta` commander damage from one commander dealt to a seat, which also takes
 * the same life away, and the rules' Out applied. Taps from the same commander to the same seat
 * this close together are one running change: one history event, as life does. The game given is
 * never touched. */
export function changeDamage(
  game: Game,
  to: number,
  from: number,
  commander: number,
  delta: number,
  at: number = Date.now(),
): Game {
  const target = game.seats[to]
  if (!target || !game.seats[from] || delta === 0) return game
  // The damage matrix grows as damage is dealt: one row per dealing seat, one count per commander.
  const rows = target.damage.map((row) => [...row])
  while (rows.length <= from) rows.push([])
  const column = [...(rows[from] ?? [])]
  const had = column[commander] ?? 0
  const now = Math.max(0, had + delta)
  if (now === had) return game
  const applied = now - had
  // The column is kept dense, so what is stored is what comes back.
  while (column.length <= commander) column.push(0)
  column[commander] = now
  rows[from] = column
  const life = clampLife(target.life - applied)
  const seats = game.seats.map((s, i) => (i === to ? { ...s, damage: rows, life } : s))
  // The running change adds up: a damage event from the same commander to the same seat within
  // the window of the last one merges into it.
  const last = game.history[game.history.length - 1]
  let history: GameEvent[]
  if (
    last &&
    last.what === 'damage' &&
    last.seat === to &&
    last.from === from &&
    last.commander === commander &&
    at - last.at < MERGE_MS
  ) {
    history = [...game.history.slice(0, -1), { ...last, at, delta: last.delta + applied }]
  } else {
    history = [
      ...game.history,
      { at, turn: game.turn, seat: to, what: 'damage' as const, delta: applied, from, commander },
    ]
  }
  const next = { ...game, seats, history }
  // Only damage taken can end the seat, as with poison.
  return applied > 0 && now >= COMMANDER_DAMAGE_OUT ? markOut(next, to, 'damage', at) : next
}

/** A new game with one colour of a seat's mana pool changed by `delta`, never below 0. Mana
 * changes are not history. The game given is never touched. */
export function changeMana(game: Game, seat: number, color: ManaColor, delta: number): Game {
  const current = game.seats[seat]
  if (!current) return game
  const mana = { ...current.mana, [color]: Math.max(0, current.mana[color] + delta) }
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, mana } : s))
  return { ...game, seats }
}

/** A new game with a seat's mana pool emptied. Not history. The game given is never touched. */
export function emptyMana(game: Game, seat: number): Game {
  const current = game.seats[seat]
  if (!current) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, mana: zeroMana() } : s))
  return { ...game, seats }
}

/** A new game with one colour of a seat's mana pool switched on or off: on adds the colour, kept
 * in `MANA_COLORS` order, and off removes it and sets only that colour's mana to 0. The colour
 * switches are not history, as the mana changes are not. When nothing changes the game comes back
 * as it is. The game given is never touched. */
export function setPool(game: Game, seat: number, color: ManaColor, on: boolean): Game {
  const current = game.seats[seat]
  if (!current || current.pool.includes(color) === on) return game
  const pool = on
    ? MANA_COLORS.filter((c) => c === color || current.pool.includes(c))
    : current.pool.filter((c) => c !== color)
  const mana = on ? current.mana : { ...current.mana, [color]: 0 }
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, pool, mana } : s))
  return { ...game, seats }
}

/** A new game with one commander's damage watched or not: on only adds the key, and off removes it
 * and, when that commander's damage is above 0, steps the damage back through changeDamage, so the
 * life returns as it does when damage is stepped down. Not history of its own. When nothing changes
 * the game comes back as it is. The game given is never touched. */
export function setWatch(game: Game, seat: number, from: number, commander: number, on: boolean): Game {
  const current = game.seats[seat]
  if (!current) return game
  const key = `${from}-${commander}`
  // Damage dealt before its switch was on shows too, so switching it off takes it back as well.
  const value = current.damage[from]?.[commander] ?? 0
  if (current.watch.includes(key) === on && (on || value === 0)) return game
  const watch = on ? [...current.watch, key] : current.watch.filter((w) => w !== key)
  const next = { ...game, seats: game.seats.map((s, i) => (i === seat ? { ...s, watch } : s)) }
  if (on || value <= 0) return next
  return changeDamage(next, seat, from, commander, -value)
}

/** A new game with a seat marked out, or tapped back in; coming back clears how it went out, and
 * the event carries the reason with it, so Undo puts the reason back. The game given is never
 * touched. */
export function setOut(game: Game, seat: number, out: boolean, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current || current.out === out) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, out, out_by: null } : s))
  const event: GameEvent = { at, turn: game.turn, seat, what: 'out', delta: out ? 1 : 0 }
  if (!out && current.out_by !== null) event.out_by = current.out_by
  const history = [...game.history, event]
  return { ...game, seats, history }
}

/** A new game with a seat forfeiting: out, and the seat records it went out by forfeit. The game
 * given is never touched. */
export function forfeit(game: Game, seat: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current || current.out) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, out: true, out_by: 'forfeit' as const } : s))
  const history = [...game.history, { at, turn: game.turn, seat, what: 'out' as const, delta: 1 }]
  return { ...game, seats, history }
}

/** A new game with a seat declaring death: out, and the seat records it went out by life. Life at
 * 0 or below does not end a seat on its own; only this press does. A seat already out, or one with
 * life above 0, does nothing. The game given is never touched. */
export function declareDeath(game: Game, seat: number, at: number = Date.now()): Game {
  const current = game.seats[seat]
  if (!current || current.out || current.life > 0) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, out: true, out_by: 'life' as const } : s))
  const history = [...game.history, { at, turn: game.turn, seat, what: 'out' as const, delta: 1 }]
  return { ...game, seats, history }
}

/** The two markers the table shares: the Monarch and the Initiative. One holder each, or none. */
export type Marker = 'monarch' | 'initiative'

/** A new game with a marker given to a seat, or taken away: taking it moves it from whoever had
 * it. The game given is never touched. */
export function setMarker(game: Game, marker: Marker, seat: number | null): Game {
  return { ...game, [marker]: seat }
}

/** A new game with the turn passed clockwise to the next seat not out, as a history event that
 * names who now plays. The turn number goes up when the pass steps onto or over the seat that
 * started (`first`), on the seats walked from the active one to the next. With no seat left to
 * pass to the game comes back as it is. The game given is never touched. */
export function advanceTurn(game: Game, at: number = Date.now()): Game {
  const n = game.seats.length
  if (n === 0) return game
  // The next seat not out, clockwise from the active one; the seats walked on the way are the
  // ones the turn counts over, the out seats among them walked over too.
  let next = -1
  let turn = game.turn
  for (let k = 1; k < n; k++) {
    const i = (game.active + k) % n
    if (i === game.first) turn = game.turn + 1
    if (game.seats[i] && !game.seats[i].out) {
      next = i
      break
    }
  }
  if (next === -1) return game
  // The active seat's turn clock stops with the turn: its running time goes into the seat, and a
  // clock that was running starts again on the seat now active.
  const elapsed = game.turn_since > 0 ? Math.max(0, at - game.turn_since) : 0
  const seats = game.seats.map((s, i) =>
    i === game.active && elapsed > 0 ? { ...s, time_ms: s.time_ms + elapsed } : s,
  )
  return {
    ...game,
    seats,
    turn,
    active: next,
    turn_since: game.turn_since > 0 ? at : game.turn_since,
    // The event names who now plays and carries the seat passed from, so Undo can take it back;
    // its delta is the turn number's step, 0 or 1.
    history: [
      ...game.history,
      { at, turn, seat: next, what: 'turn' as const, delta: turn - game.turn, from: game.active },
    ],
  }
}

/** A new game with the turn clock stopped: the active seat's running time goes into it, and the
 * clock waits for resumeTurn. Time while the table is closed is not counted. Not history. The
 * game given is never touched. */
export function pauseTurn(game: Game, at: number = Date.now()): Game {
  if (game.turn_since <= 0) return game
  const elapsed = Math.max(0, at - game.turn_since)
  const seats = game.seats.map((s, i) =>
    i === game.active && elapsed > 0 ? { ...s, time_ms: s.time_ms + elapsed } : s,
  )
  return { ...game, seats, turn_since: 0 }
}

/** A new game with the turn clock started again on the active seat, when it is stopped; a clock
 * already running is left as it is. Not history. The game given is never touched. */
export function resumeTurn(game: Game, at: number = Date.now()): Game {
  if (game.turn_since > 0) return game
  return { ...game, turn_since: at }
}

/** The rules' Out, applied by the change that caused it: the seat is marked out with how it went
 * out, and an event of its own. Coming back is only ever a tap on Revive, which holds. */
function markOut(game: Game, seat: number, outBy: OutBy, at: number): Game {
  const current = game.seats[seat]
  if (!current || current.out) return game
  const seats = game.seats.map((s, i) => (i === seat ? { ...s, out: true, out_by: outBy } : s))
  const history = [...game.history, { at, turn: game.turn, seat, what: 'out' as const, delta: 1 }]
  return { ...game, seats, history }
}

/** A new game with the newest history event reversed exactly and removed. A damage event gives
 * the life back too; an out event taps the seat back in or out. With nothing to undo the game
 * comes back as it is. The game given is never touched. */
export function undoLast(game: Game): Game {
  const last = game.history[game.history.length - 1]
  if (!last) return game
  if (last.what === 'turn') {
    // The turn event carries the seat it passed from and the turn number's step.
    return {
      ...game,
      turn: game.turn - last.delta,
      active: last.from ?? game.active,
      history: game.history.slice(0, -1),
    }
  }
  if (last.seat === null) return game
  const seats = game.seats.map((s) => ({ ...s }))
  const seat = seats[last.seat]
  if (!seat) return game
  if (last.what === 'life') {
    seat.life = clampLife(seat.life - last.delta)
  } else if (last.what === 'poison') {
    seat.poison = Math.max(0, seat.poison - last.delta)
    seat.counters = syncCounters(seat.counters, seat.poison, seat.tax)
  } else if (last.what === 'tax') {
    const tax = [...seat.tax]
    const i = last.commander ?? 0
    tax[i] = Math.max(0, (tax[i] ?? 0) - last.delta)
    seat.tax = tax
    seat.counters = syncCounters(seat.counters, seat.poison, tax)
  } else if (last.what === 'damage') {
    const rows = seat.damage.map((row) => [...row])
    const f = last.from ?? 0
    const c = last.commander ?? 0
    if (rows[f]) rows[f][c] = Math.max(0, (rows[f][c] ?? 0) - last.delta)
    seat.damage = rows
    seat.life = clampLife(seat.life + last.delta)
  } else if (last.what === 'counter') {
    // A counter event gives its value back; a counter taken off the seat since has nothing to
    // give it back to, and stays off.
    const kind = last.counter
    if (kind === undefined) return game
    seat.counters = seat.counters.map((c) => (c.kind === kind ? { ...c, value: Math.max(0, c.value - last.delta) } : c))
  } else if (last.what === 'out') {
    // The event carried the state the seat went to; undo goes back to the other one. A Revive
    // carries the reason the seat was out, so undoing it puts the reason back.
    seat.out = last.delta === 0
    seat.out_by = seat.out ? (last.out_by ?? null) : null
  }
  return { ...game, seats, history: game.history.slice(0, -1) }
}

/** One stored game with what the server knows of it. `changed` is this device's own moment of the
 * last change made by a player; `base` the server's `updated_at` this copy came from or was last
 * taken with, or null for a copy the server never answered to; `sent` whether the server has this
 * very state. */
export interface StoredGame {
  game: Game
  changed: number
  base: number | null
  sent: boolean
}

const gameKey = (userId: number, gameId: string) => `aethertap:game:${userId}:${gameId}`
const oldGameKey = (username: string) => `aethertap:game:${username}`
const movedKey = (username: string) => `aethertap:moved:${username}`
const writerKey = 'aethertap:writer'

/** One stored entry as it is read back: a value that is not the shape of one is no entry, and the
 * fields added after it was written start at their defaults. */
function readEntry(value: string | null): StoredGame | null {
  if (value === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const e = parsed as StoredGame
  const game = readGame(e.game)
  if (game === null) return null
  return {
    game,
    changed: typeof e.changed === 'number' ? e.changed : 0,
    base: typeof e.base === 'number' ? e.base : null,
    sent: e.sent === true,
  }
}

/** Every stored game of the user, each with what the server knows of it, in the order the keys
 * were made. A value that does not parse is no game and is left out. */
export function loadGames(userId: number): StoredGame[] {
  const prefix = `aethertap:game:${userId}:`
  const stored: StoredGame[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key === null || !key.startsWith(prefix)) continue
    const entry = readEntry(localStorage.getItem(key))
    if (entry !== null) stored.push(entry)
  }
  return stored
}

/** The stored entry for a game, or null: nothing stored, or a value that does not parse. */
export function loadStored(userId: number, gameId: string): StoredGame | null {
  return readEntry(localStorage.getItem(gameKey(userId, gameId)))
}

/** The stored game for a game at its own key, or null: nothing stored, or a value that does not
 * parse. */
export function loadGame(userId: number, gameId: string): Game | null {
  return loadStored(userId, gameId)?.game ?? null
}

/** A game as it is read back, from the device's storage or from the server's answer: a value that
 * is not the shape of a game is no game, and the fields added after it was written start at their
 * defaults. */
export function readGame(value: unknown): Game | null {
  // A value that is not the shape of a game is no game, the way a bad parse is.
  if (typeof value !== 'object' || value === null) return null
  const g = value as Game
  if (typeof g.id !== 'string' || !Array.isArray(g.seats)) return null
  return storedGame(g)
}

/** The layout a game is drawn in: the one it chose, else the first for its number of seats, or null while
 * there is none for it. */
export function tableLayout(game: Game) {
  return LAYOUTS.find((l) => l.key === game.layout) ?? LAYOUTS.find((l) => l.count === game.seats.length) ?? null
}

/** A game stored before the counters, the history, `first`, `out_by` and the markers were added
 * still loads: the fields missing from it start empty, and `first` starts as `active`. A seat
 * stored before the counters were kept carries none, its turn time is 0, and the turn clock stops
 * until the table opens again. A game stored before the opening and `playing` were kept loads with
 * no opening and as playing, the state a game past its high roll is in. */
function storedGame(g: Game): Game {
  const active = typeof g.active === 'number' ? g.active : 0
  return {
    ...g,
    history: Array.isArray(g.history) ? g.history : [],
    active,
    first: typeof g.first === 'number' ? g.first : active,
    opening: storedOpening(g.opening),
    playing: typeof g.playing === 'boolean' ? g.playing : true,
    monarch: typeof g.monarch === 'number' ? g.monarch : null,
    initiative: typeof g.initiative === 'number' ? g.initiative : null,
    facing: storedFacing(g.facing),
    turn_since: 0,
    seats: g.seats.map((s) => {
      const poison = typeof s.poison === 'number' ? s.poison : 0
      const tax = Array.isArray(s.tax) ? s.tax : []
      const commanders = Array.isArray(s.commanders) ? s.commanders : []
      const stored = Array.isArray(s.counters) ? s.counters.filter(okCounter) : null
      const mana = s.mana && typeof s.mana === 'object' ? { ...zeroMana(), ...s.mana } : zeroMana()
      return {
        ...s,
        // A guest was a saved player once, with an id of its own; only the name on the seat counts.
        who: s.who ? (s.who.kind === 'user' ? s.who : { kind: 'guest' }) : null,
        commanders,
        poison,
        tax,
        counters: syncCounters(stored ?? [], poison, tax),
        time_ms: typeof s.time_ms === 'number' ? s.time_ms : 0,
        out: s.out === true,
        out_by: s.out === true && s.out_by != null ? s.out_by : null,
        mana,
        // A colour is on when the stored pool is an array holding it, or when the seat already
        // holds mana of it above 0. An older stored pool of `true` or `false` is no array, so only
        // the mana above 0 carries over, and nobody loses it on the read.
        pool: MANA_COLORS.filter((color) => (Array.isArray(s.pool) && s.pool.includes(color)) || mana[color] > 0),
        // A seat stored without the field, or with one that is no array of strings, watches none.
        watch: Array.isArray(s.watch) ? s.watch.filter((w) => typeof w === 'string') : [],
        damage: Array.isArray(s.damage) ? s.damage : [],
      }
    }),
  }
}

/** The opening a stored game loads with: the rolls as sent when they are the shape of an opening,
 * and none otherwise. */
function storedOpening(value: Game['opening']): GameOpening | null {
  if (typeof value !== 'object' || value === null) return null
  if (!Array.isArray(value.rolls) || typeof value.winner !== 'number') return null
  return value
}

/** The facing a stored game loads with: the old switch's `true` is 0, a number of the four edges
 * stays, and nothing or `false` is `'own'`. */
function storedFacing(value: unknown): GameFacing {
  if (value === true) return 0
  return value === 0 || value === 90 || value === 180 || value === 270 ? value : 'own'
}

/** Writes one stored entry. A write that throws (a full storage) is caught: the game goes on in
 * memory, and a tap is never broken by the storage being full. */
function writeEntry(userId: number, gameId: string, entry: StoredGame): void {
  try {
    localStorage.setItem(gameKey(userId, gameId), JSON.stringify(entry))
  } catch {
    // A full storage must not break a tap: the game goes on in memory.
  }
}

/** Keeps a player's change to a game: the moment it was made is this device's own now, and the
 * server does not have this state yet. The copy's base stays as it was. */
export function saveGame(userId: number, game: Game): void {
  const before = loadStored(userId, game.id)
  writeEntry(userId, game.id, { game, changed: Date.now(), base: before?.base ?? null, sent: false })
}

/** Keeps a change that is not a player's change, the turn clock stopping and starting: the game is
 * stored as it is, and `changed` and `sent` stay as they were. */
export function keepGame(userId: number, game: Game): void {
  const before = loadStored(userId, game.id)
  writeEntry(userId, game.id, {
    game,
    changed: before?.changed ?? Date.now(),
    base: before?.base ?? null,
    sent: before?.sent ?? false,
  })
}

/** Keeps a copy taken from the server: the server has this very state, and its moment is the
 * copy's base. `base` null when the answer carried no moment, as a kept answer in the app does. */
export function takeGame(userId: number, game: Game, base: number | null): void {
  writeEntry(userId, game.id, { game, changed: Date.now(), base, sent: true })
}

/** Records a send that went through: the server kept the state at its moment, the copy's new
 * base. `changed` is the moment of the state that was sent; the copy is sent only while the stored
 * `changed` is still that one, so a change made meanwhile is not sent. */
export function markSent(userId: number, gameId: string, base: number, changed: number): void {
  const before = loadStored(userId, gameId)
  if (before === null) return
  writeEntry(userId, gameId, { ...before, base, sent: before.changed === changed })
}

export function clearGame(userId: number, gameId: string): void {
  localStorage.removeItem(gameKey(userId, gameId))
}

/** The random id this device's sends carry as the state's writer, made once and kept on the
 * device. */
export function writerId(): string {
  try {
    const kept = localStorage.getItem(writerKey)
    if (kept !== null && kept !== '') return kept
    const made = newId()
    localStorage.setItem(writerKey, made)
    return made
  } catch {
    // No storage to keep it in: a new one per send is no worse than none.
    return newId()
  }
}

/** Moves what is stored under the old keys, by the user's name, to the new ones, by the user's id:
 * the stored game to its own key with `base` null and not sent, and the waiting list to the user's
 * own. The old keys go once the move is whole, and a mark keeps it from running again over games
 * made under the new keys; a move that cannot be written whole is tried again next time. Nothing a
 * player has is lost. */
export function migrateStored(userId: number, username: string): void {
  try {
    if (localStorage.getItem(movedKey(username)) !== null) return
    const oldGame = localStorage.getItem(oldGameKey(username))
    if (oldGame !== null) {
      let parsed: unknown
      try {
        parsed = JSON.parse(oldGame)
      } catch {
        parsed = null
      }
      const game = readGame(parsed)
      // A game already stored under the new keys stays; the old one is only a copy of it now.
      if (game !== null && localStorage.getItem(gameKey(userId, game.id)) === null) {
        // The old save stamped the moment it was made inside the game; it is the copy's changed.
        const stamped = typeof parsed === 'object' && parsed !== null ? (parsed as Game).updated_at : undefined
        writeEntryMigrated(userId, game.id, {
          game,
          changed: typeof stamped === 'number' ? stamped : Date.now(),
          base: null,
          sent: false,
        })
      }
    }
    const oldUnsent = localStorage.getItem(oldUnsentKey(username))
    if (oldUnsent !== null) {
      let parsed: unknown
      try {
        parsed = JSON.parse(oldUnsent)
      } catch {
        parsed = null
      }
      const waiting = Array.isArray(parsed) ? (parsed as FinishedGame[]) : []
      // The waiting list under the new key, if there is one already, keeps its own games; the old
      // ones join it, and none is held twice.
      const now = loadUnsent(userId)
      const joined = [...waiting.filter((g) => !now.some((n) => n.device_id === g.device_id)), ...now]
      saveUnsent(userId, joined)
    }
    localStorage.removeItem(oldGameKey(username))
    localStorage.removeItem(oldUnsentKey(username))
    localStorage.setItem(movedKey(username), '1')
  } catch {
    // The move is not whole: nothing is marked moved, and it is tried again next time.
  }
}

/** The move's write, which must throw to be caught by the move's own hand, not the tap's. */
function writeEntryMigrated(userId: number, gameId: string, entry: StoredGame): void {
  localStorage.setItem(gameKey(userId, gameId), JSON.stringify(entry))
}

/** One seat's place in a layout: its CSS grid area, and the rotation of its panel. 0 reads from
 * the phone's bottom edge, 90 from its left edge, 180 from the top and 270 from the right, for a
 * phone lying flat in portrait. */
export interface LayoutSeat {
  /** The CSS grid-area: row start / column start / row end / column end. */
  area: string
  rotate: 0 | 90 | 180 | 270
}

export interface Layout {
  key: string
  /** How many players the layout seats. */
  count: number
  label: string
  /** Whether the New game screen offers it. Games stored or saved with a key left out of the
   * picker still load and draw, so the old arrangements stay in the data, marked not offered. */
  offered: boolean
  cols: number
  rows: number
  /** Each row's share of the height in fr: a wide row 3, a side row 5, so a wide row is shorter. */
  rowFr: number[]
  /** The seats in seat order: clockwise round the table, starting at the top, so the right-hand
   * cells come before the left-hand ones. An empty cell is part of the grid but holds no seat. */
  seats: LayoutSeat[]
}

/** The seat arrangements, for a phone lying flat in portrait, in the order the New game screen's
 * picker shows them. Seats are numbered clockwise round the table, starting at the top. */
export const LAYOUTS: readonly Layout[] = [
  {
    key: 'two-facing',
    count: 2,
    label: 'Two facing',
    offered: true,
    cols: 1,
    rows: 2,
    rowFr: [3, 3],
    seats: [
      { area: '1 / 1 / 2 / 2', rotate: 180 },
      { area: '2 / 1 / 3 / 2', rotate: 0 },
    ],
  },
  {
    key: 'two-sides',
    count: 2,
    label: 'Two sides',
    offered: true,
    cols: 2,
    rows: 1,
    rowFr: [5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-open-bl',
    count: 3,
    label: 'Three open bottom left',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-open-br',
    count: 3,
    label: 'Three open bottom right',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-end-bottom',
    count: 3,
    label: 'Three end bottom',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 3],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 3', rotate: 0 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-open-tl',
    count: 3,
    label: 'Three open top left',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-open-tr',
    count: 3,
    label: 'Three open top right',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 1 / 2 / 2', rotate: 90 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-end',
    count: 3,
    label: 'Three end',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [3, 5],
    seats: [
      { area: '1 / 1 / 2 / 3', rotate: 180 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'three-sides',
    count: 3,
    label: 'Three sides',
    offered: false,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 2 / 3 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'four-ends',
    count: 4,
    label: 'Four ends',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [3, 5, 3],
    seats: [
      { area: '1 / 1 / 2 / 3', rotate: 180 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 3', rotate: 0 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'four-sides',
    count: 4,
    label: 'Four sides',
    offered: true,
    cols: 2,
    rows: 2,
    rowFr: [5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-end-bottom',
    count: 5,
    label: 'Five end bottom',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 3],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 3', rotate: 0 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-open-bl',
    count: 5,
    label: 'Five open bottom left',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-open-br',
    count: 5,
    label: 'Five open bottom right',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-end',
    count: 5,
    label: 'Five end',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [3, 5, 5],
    seats: [
      { area: '1 / 1 / 2 / 3', rotate: 180 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-open-tl',
    count: 5,
    label: 'Five open top left',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-open-tr',
    count: 5,
    label: 'Five open top right',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 5],
    seats: [
      { area: '1 / 1 / 2 / 2', rotate: 90 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'five-ends',
    count: 5,
    label: 'Five ends',
    offered: false,
    cols: 2,
    rows: 3,
    rowFr: [3, 5, 5],
    seats: [
      { area: '1 / 1 / 2 / 3', rotate: 180 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 0 },
      { area: '3 / 1 / 4 / 2', rotate: 0 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
  {
    key: 'six-sides',
    count: 6,
    label: 'Six sides',
    offered: true,
    cols: 2,
    rows: 3,
    rowFr: [5, 5, 5],
    seats: [
      { area: '1 / 2 / 2 / 3', rotate: 270 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
      { area: '1 / 1 / 2 / 2', rotate: 90 },
    ],
  },
  {
    key: 'six-ends',
    count: 6,
    label: 'Six ends',
    offered: true,
    cols: 2,
    rows: 4,
    rowFr: [3, 5, 5, 3],
    seats: [
      { area: '1 / 1 / 2 / 3', rotate: 180 },
      { area: '2 / 2 / 3 / 3', rotate: 270 },
      { area: '3 / 2 / 4 / 3', rotate: 270 },
      { area: '4 / 1 / 5 / 3', rotate: 0 },
      { area: '3 / 1 / 4 / 2', rotate: 90 },
      { area: '2 / 1 / 3 / 2', rotate: 90 },
    ],
  },
]

/** The layouts the New game screen offers for `count` players, in LAYOUTS order. */
export function layoutsFor(count: number): readonly Layout[] {
  return LAYOUTS.filter((l) => l.offered && l.count === count)
}

/** A grid area's four numbers: row start, column start, row end and column end, the ends
 * exclusive. */
function parseArea(area: string): [number, number, number, number] {
  const [rs, cs, re, ce] = area.split(' / ').map(Number)
  return [rs ?? 1, cs ?? 1, re ?? 1, ce ?? 1]
}

/** A layout drawn transposed, for a table wider than tall: columns and rows swapped and every tile
 * turned 90 degrees more, so the seats keep their order round the table and each still reads from
 * its player's edge. */
export function transposeLayout(layout: Layout): { cols: number; rows: number; seats: LayoutSeat[] } {
  const rows = layout.rows
  return {
    cols: layout.rows,
    rows: layout.cols,
    seats: layout.seats.map((s) => {
      const [rs, cs, re, ce] = parseArea(s.area)
      return {
        area: `${cs} / ${rows - re + 2} / ${ce} / ${rows - rs + 2}`,
        rotate: ((s.rotate + 90) % 360) as 0 | 90 | 180 | 270,
      }
    }),
  }
}

/** The grid areas no seat holds: the empty cells of a layout, drawn as a faint tile in the picker
 * and as the plain gap on the table. */
export function emptyAreas(layout: Layout): string[] {
  const out: string[] = []
  for (let r = 1; r <= layout.rows; r++) {
    for (let c = 1; c <= layout.cols; c++) {
      const held = layout.seats.some((s) => {
        const [rs, cs, re, ce] = parseArea(s.area)
        return r >= rs && r < re && c >= cs && c < ce
      })
      if (!held) out.push(`${r} / ${c} / ${r + 1} / ${c + 1}`)
    }
  }
  return out
}

/** A deck of any user's, as the New game screen offers it: names only, never the cards. */
export interface GameDeck {
  user_id: number
  /** The owner's name. */
  username: string
  deck_id: number
  name: string
  format: string | null
  /** The commanders' names in board order; empty for none. */
  commanders: string[]
  art: string | null
}

export const GAME_DECKS = ['game-decks'] as const

/** The players a seat can borrow from: every user but the one in the seat who has a deck, by
 * name, each with those decks. */
export function lendersOf(decks: readonly GameDeck[], user: number | null) {
  const lenders = new Map<number, { user_id: number; username: string; decks: GameDeck[] }>()
  for (const d of decks) {
    if (d.user_id === user) continue
    const l = lenders.get(d.user_id) ?? { user_id: d.user_id, username: d.username, decks: [] }
    l.decks.push(d)
    lenders.set(d.user_id, l)
  }
  return [...lenders.values()].sort((a, b) => a.username.localeCompare(b.username))
}

/** Every user's decks, for the New game screen's deck picks. */
export function useGameDecks() {
  return useQuery({ queryKey: GAME_DECKS, queryFn: () => api<GameDeck[]>('/api/games/decks') })
}

/** The seat of a finished game as the server saves it: who sat it, the name as it was, the deck
 * and commanders as they were, and the counters it ended on. */
export interface FinishedSeat {
  user: number | null
  /** Whether a guest sat here, known only by the name; false for a user and an unclaimed seat. */
  guest: boolean
  name: string
  deck: number | null
  deck_name: string | null
  commanders: string[]
  life: number
  poison: number
  out: boolean
  /** How the seat went out; null for a seat not out. */
  out_by: OutBy | null
  /** The counters the seat carried, with their final values, poison and tax among them. */
  counters: SeatCounter[]
  /** The time the seat spent on its turns, in ms. */
  time_ms: number
}
/** A finished game as it is sent to the server to be kept. The times are Unix seconds. */
export interface FinishedGame {
  device_id: string
  format: GameFormat
  starting_life: number
  layout: string
  started_at: number
  ended_at: number
  turns: number
  /** The winning seat's number, or null for a draw. */
  winner: number | null
  /** The seat the game started from, the game's `first`; the server counts the games started. */
  first_seat: number
  seats: FinishedSeat[]
}
/** The seat that wins when exactly one seat is not out: its seat number, or null when the game has
 * no sole survivor. */
export function winnerSeat(game: Game): number | null {
  const notOut = game.seats.flatMap((s, i) => (s.out ? [] : [i]))
  return notOut.length === 1 ? (notOut[0] ?? null) : null
}
/** Builds the finished game to send: the device game with its winner and the moment it ended. The
 * game given is never touched; its times go from ms to the Unix seconds the server keeps. */
export function finishedGame(game: Game, winner: number | null, endedAt: number = Date.now()): FinishedGame {
  return {
    device_id: game.id,
    format: game.format,
    starting_life: game.starting_life,
    layout: game.layout,
    started_at: Math.floor(game.started_at / 1000),
    ended_at: Math.floor(endedAt / 1000),
    turns: game.turn,
    winner,
    first_seat: game.first,
    seats: game.seats.map((s) => ({
      user: s.who?.kind === 'user' ? s.who.id : null,
      guest: s.who?.kind === 'guest',
      name: s.name,
      deck: s.deck?.id ?? null,
      deck_name: s.deck?.name ?? null,
      commanders: s.commanders,
      life: s.life,
      poison: s.poison,
      out: s.out,
      out_by: s.out ? s.out_by : null,
      counters: s.counters,
      time_ms: s.time_ms,
    })),
  }
}

/** One seat of a saved game, as the server answers it. */
export interface SavedGameSeat {
  seat: number
  user: number | null
  name: string
  deck: number | null
  deck_name: string | null
  commanders: string[]
  life: number
  poison: number
  out: boolean
  /** How the seat went out; null for a seat not out. */
  out_by: OutBy | null
  /** The counters the seat carried, with their final values; empty for a game kept before they
   * were kept. */
  counters: SeatCounter[]
  /** The time the seat spent on its turns, in ms; 0 for a game kept before it was kept. */
  time_ms: number
}
/** A saved game with its seats, as the server keeps and lists it. */
export interface SavedGame {
  id: number
  device_id: string
  format: GameFormat
  starting_life: number
  layout: string
  started_at: number
  ended_at: number
  turns: number
  winner: number | null
  /** Who saved the game, by username; null once that user is gone. */
  host: string | null
  /** Whether the signed-in user may delete this game: the host, or an admin. */
  can_delete: boolean
  seats: SavedGameSeat[]
}
export const GAMES = ['games'] as const
/** The games the signed-in user hosted, or sat in and accepted, newest ended first. */
export function useGames() {
  return useQuery({ queryKey: GAMES, queryFn: () => api<SavedGame[]>('/api/games') })
}
export const WAITING_GAMES = ['waiting-games'] as const
/** The games another player saved that the signed-in user has yet to accept or discard, newest ended
 * first. The menu counts them on every page, so they are asked for again each minute. */
export function useWaitingGames() {
  return useQuery({
    queryKey: WAITING_GAMES,
    queryFn: () => api<SavedGame[]>('/api/games/waiting'),
    refetchInterval: 60_000,
  })
}

const unsentKey = (userId: number) => `aethertap:unsent:${userId}`
const oldUnsentKey = (username: string) => `aethertap:unsent:${username}`
/** The finished games waiting to be sent, oldest first: nothing stored, or a value that does not
 * parse, is an empty list. */
export function loadUnsent(userId: number): FinishedGame[] {
  const raw = localStorage.getItem(unsentKey(userId))
  if (raw === null) return []
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return []
  }
  return Array.isArray(value) ? (value as FinishedGame[]) : []
}
/** Keeps the finished games waiting to be sent; an empty list clears the stored value. */
export function saveUnsent(userId: number, games: FinishedGame[]): void {
  if (games.length === 0) localStorage.removeItem(unsentKey(userId))
  else localStorage.setItem(unsentKey(userId), JSON.stringify(games))
}
/** Adds a finished game to the waiting list and answers the whole list. The same game is never
 * held twice: a game ended again replaces what waits of it. */
export function pushUnsent(userId: number, game: FinishedGame): FinishedGame[] {
  const games = [...loadUnsent(userId).filter((g) => g.device_id !== game.device_id), game]
  saveUnsent(userId, games)
  return games
}

/** Whether a send that failed waits in the unsent list and is tried again: a refusal from the
 * server, an ApiError below 500, is final and is not queued, while no answer at all, a server error
 * of 500 and above, or a session ended (401) or held (403, a password change or two factor is due)
 * waits: those are no answer the game may get later, not a refusal of the game itself. */
export function waitsForRetry(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  if (error.status === 401 || error.status === 403) return true
  return error.status >= 500
}

/** The waiting list without one game, the one it is matched to by its device: a send that just
 * ended lets only itself go. */
export function withoutGame(games: FinishedGame[], gone: FinishedGame): FinishedGame[] {
  return games.filter((g) => g.device_id !== gone.device_id)
}

/** Sends every waiting game one by one and says what the pass found: how many went, how many the
 * server refused with its reason, and how many still wait. Each game that was sent leaves the list
 * as it stands at that moment, so a game finished in another tab meanwhile is never lost; one the
 * server is not reached for (or holds the session for) stays and is tried again. */
export async function sendWaiting(
  userId: number,
  send: (game: FinishedGame) => Promise<unknown>,
): Promise<{ sent: number; refused: number; message: string | null; waiting: number }> {
  let sent = 0
  let refused = 0
  let message: string | null = null
  for (const game of loadUnsent(userId)) {
    try {
      await send(game)
      sent++
      saveUnsent(userId, withoutGame(loadUnsent(userId), game))
    } catch (error) {
      if (waitsForRetry(error)) continue
      refused++
      message ??= errorText(error)
      saveUnsent(userId, withoutGame(loadUnsent(userId), game))
    }
  }
  return { sent, refused, message, waiting: loadUnsent(userId).length }
}
