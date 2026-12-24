import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

/** One line of a statistics answer: a deck's or commander's name as it was at the table, the
 * games played with it, and the games won with it. */
export interface StatRow {
  name: string
  games: number
  wins: number
  /** The art crop of the (first) commander's card, found by name; nothing for a deck's row or a
   * card not kept. */
  art: string | null
  /** The format of the newest game played with this deck; nothing on a commander's row. */
  format: string | null
}
/** One month with games: its `YYYY-MM` key by the moment the game ended, in UTC, the games
 * played in it and the games won. */
export interface MonthRow {
  month: string
  games: number
  wins: number
}
/** The current run over the newest games: a run of wins or of losses. A draw ends a run. */
export interface Streak {
  kind: 'win' | 'loss'
  count: number
}
/** The games the user started: how many they started and how many of them they won. Games sent
 * without the seat they started from are left out of both. */
export interface FirstRecord {
  games: number
  wins: number
}
/** How the user went out in the games they did not win, by the way each seat ended; the seats of
 * older games with no way kept count as unknown. */
export interface OutByRecord {
  life: number
  poison: number
  damage: number
  forfeit: number
  unknown: number
}
/** One head to head line: an opponent, or an opposing commander, the games played against them,
 * the user's wins and theirs. */
export interface HeadToHead {
  name: string
  games: number
  my_wins: number
  their_wins: number
  /** The art crop of the commander's card, found by name; nothing on an opponent's line. */
  art: string | null
}
/** The signed-in user's own statistics, as the server keeps them. */
export interface GameStats {
  games: number
  wins: number
  draws: number
  by_deck: StatRow[]
  by_commander: StatRow[]
  /** The months with games, oldest first. */
  by_month: MonthRow[]
  /** The current run over the newest games, or nothing when the newest is a draw or none played. */
  streak: Streak | null
  /** The games the user started, and the wins in them. */
  first: FirstRecord
  /** How the user went out in the games they did not win. */
  out_by: OutByRecord
  /** The average length in minutes and the average turns over the user's games. */
  average_minutes: number
  average_turns: number
  /** The opponents met most, head to head. */
  opponents: HeadToHead[]
  /** The opposing commanders faced most, head to head. */
  against_commanders: HeadToHead[]
}
/** A deck's record: the games it was played in, and the games won with it. */
export interface DeckRecord {
  games: number
  wins: number
}
/** The query key of the signed-in user's statistics. */
export const GAME_STATS = ['game-stats'] as const
/** The query key of one deck's record. */
export const deckRecordKey = (deckId: number) => ['deck-record', deckId] as const
/** The win rate as a whole percent: no games is 0, never a division by nothing. */
export function winRate(wins: number, games: number): number {
  if (games <= 0) return 0
  return Math.round((wins / games) * 100)
}
/** The win rate as text, such as "42%". */
export function winRateText(wins: number, games: number): string {
  return `${winRate(wins, games)}%`
}
/** The current run as text, such as "3 wins in a row"; nothing when there is no run, so the page
 * can say so itself. */
export function streakText(streak: Streak | null): string | null {
  if (!streak || streak.count <= 0) return null
  const word = streak.kind === 'win' ? 'win' : 'loss'
  const plural = streak.kind === 'win' ? 's' : 'es'
  return `${streak.count} ${word}${streak.count === 1 ? '' : plural} in a row`
}
/** The wins in the games the user started, such as "5 of 9"; nothing when they started none. */
export function wonFirstText(first: FirstRecord): string | null {
  if (first.games <= 0) return null
  return `${first.wins} of ${first.games}`
}
/** The games against them that neither won: other players' wins and draws, never below 0. */
export function otherResults(row: HeadToHead): number {
  return Math.max(0, row.games - row.my_wins - row.their_wins)
}
/** The month names the chart labels use, by their number. */
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A `YYYY-MM` month key as a label, such as "Nov 2025"; a key that cannot be read is shown as
 * it is, never as nothing. */
export function monthLabel(month: string): string {
  const [year, num] = month.split('-')
  const index = Number(num) - 1
  if (!year || !MONTH_NAMES[index]) return month
  return `${MONTH_NAMES[index]} ${year}`
}
/** One point of the win rate over time chart: the month, its label, the games and wins in it,
 * and the win rate as a whole percent. */
export interface MonthPoint extends MonthRow {
  label: string
  rate: number
}
/** The months as chart points, oldest first as the server sends them. */
export function monthPoints(rows: MonthRow[]): MonthPoint[] {
  return rows.map((r) => ({ ...r, label: monthLabel(r.month), rate: winRate(r.wins, r.games) }))
}
/** The last `count` months up to now, oldest first, a month with no game counting none. By UTC, as the
 * server's months are. */
export function lastMonths(rows: MonthRow[], count = 6, now = new Date()): MonthRow[] {
  return Array.from({ length: count }, (_, i) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1 - i), 1))
      .toISOString()
      .slice(0, 7)
    return rows.find((r) => r.month === month) ?? { month, games: 0, wins: 0 }
  })
}
/** The rows a bar chart shows: the most played first, `limit` at most; equal counts sort by name
 * as the server sorts them, byte by byte. */
export function topPlayed(rows: StatRow[], limit = 10): StatRow[] {
  return [...rows].sort((a, b) => b.games - a.games || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, limit)
}
/** One slice of the how-you-went-out chart: its key, the word the legend shows, its count and its
 * colour from the palette's tokens. */
export interface OutBySlice {
  key: keyof OutByRecord
  label: string
  value: number
  colour: string
}
/** The ways of going out as chart slices, in the order the legend shows them; the zero ones are
 * left out, so an empty chart is never drawn. The slices wear the palette's tokens: accent,
 * highlight, the inks and the line, never the player colours. */
export function outBySlices(outBy: OutByRecord): OutBySlice[] {
  const all: OutBySlice[] = [
    { key: 'life', label: 'Life', value: outBy.life, colour: 'var(--color-accent)' },
    { key: 'damage', label: 'Commander damage', value: outBy.damage, colour: 'var(--color-ink-faint)' },
    { key: 'poison', label: 'Poison', value: outBy.poison, colour: 'var(--color-highlight)' },
    { key: 'forfeit', label: 'Forfeit', value: outBy.forfeit, colour: 'var(--color-line-strong)' },
    { key: 'unknown', label: 'Unknown', value: outBy.unknown, colour: 'var(--color-ink-dim)' },
  ]
  return all.filter((s) => s.value > 0)
}
/** The signed-in user's own statistics; another user's and a guest's are not read. */
export function useGameStats() {
  return useQuery({
    queryKey: GAME_STATS,
    queryFn: () => api<GameStats>('/api/games/stats'),
  })
}
/** A deck's record, for the deck's page; the server answers it to the deck's owner alone. */
export function useDeckRecord(deckId: number, enabled = true) {
  return useQuery({
    enabled,
    queryKey: deckRecordKey(deckId),
    queryFn: () => api<DeckRecord>(`/api/decks/${deckId}/record`),
  })
}
