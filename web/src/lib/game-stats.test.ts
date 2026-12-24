import { describe, expect, it } from 'vitest'
import {
  monthLabel,
  monthPoints,
  otherResults,
  outBySlices,
  streakText,
  topPlayed,
  winRate,
  winRateText,
  wonFirstText,
  lastMonths,
} from '@/lib/game-stats'

describe('the win rate', () => {
  it('is 0 with no games, never a division by nothing', () => {
    expect(winRate(0, 0)).toBe(0)
    expect(winRateText(0, 0)).toBe('0%')
  })
  it('is 100 with all wins', () => {
    expect(winRate(5, 5)).toBe(100)
    expect(winRateText(5, 5)).toBe('100%')
  })
  it('is a whole percent, rounded', () => {
    expect(winRate(1, 3)).toBe(33)
    expect(winRate(2, 3)).toBe(67)
    expect(winRate(1, 2)).toBe(50)
    expect(winRateText(1, 3)).toBe('33%')
  })
})

describe('the streak text', () => {
  it('names the run and its length', () => {
    expect(streakText({ kind: 'win', count: 3 })).toBe('3 wins in a row')
    expect(streakText({ kind: 'win', count: 1 })).toBe('1 win in a row')
    expect(streakText({ kind: 'loss', count: 2 })).toBe('2 losses in a row')
  })
  it('is nothing when there is no run', () => {
    expect(streakText(null)).toBeNull()
  })
})

describe('the month label', () => {
  it('reads a YYYY-MM key as a name and a year', () => {
    expect(monthLabel('2025-11')).toBe('Nov 2025')
    expect(monthLabel('2026-01')).toBe('Jan 2026')
    expect(monthLabel('2025-12')).toBe('Dec 2025')
  })
  it('shows a key that cannot be read as it is', () => {
    expect(monthLabel('sometime')).toBe('sometime')
  })
})

describe('the months as chart points', () => {
  it('carries the label and the whole percent win rate', () => {
    expect(monthPoints([{ month: '2025-11', games: 3, wins: 1 }])).toEqual([
      { month: '2025-11', games: 3, wins: 1, label: 'Nov 2025', rate: 33 },
    ])
    expect(monthPoints([])).toEqual([])
  })
})

describe('the rows a bar chart shows', () => {
  it('takes the most played first, ten at most', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      name: `Deck ${i}`,
      games: i + 1,
      wins: 0,
      art: null,
      format: null,
    }))
    const top = topPlayed(rows)
    expect(top).toHaveLength(10)
    expect(top[0]?.name).toBe('Deck 11')
    expect(top[9]?.name).toBe('Deck 2')
  })
  it('sorts equal counts by name', () => {
    expect(
      topPlayed([
        { name: 'Bren', games: 2, wins: 1, art: null, format: null },
        { name: 'ana', games: 2, wins: 0, art: null, format: null },
      ]),
    ).toEqual([
      { name: 'Bren', games: 2, wins: 1, art: null, format: null },
      { name: 'ana', games: 2, wins: 0, art: null, format: null },
    ])
  })
})

describe('the ways of going out as slices', () => {
  it('lists Life, Commander damage, Poison, Forfeit, Unknown, each wearing its own colour', () => {
    expect(outBySlices({ life: 1, poison: 2, damage: 3, forfeit: 4, unknown: 5 })).toEqual([
      { key: 'life', label: 'Life', value: 1, colour: 'var(--color-accent)' },
      { key: 'damage', label: 'Commander damage', value: 3, colour: 'var(--color-ink-faint)' },
      { key: 'poison', label: 'Poison', value: 2, colour: 'var(--color-highlight)' },
      { key: 'forfeit', label: 'Forfeit', value: 4, colour: 'var(--color-line-strong)' },
      { key: 'unknown', label: 'Unknown', value: 5, colour: 'var(--color-ink-dim)' },
    ])
  })
  it('leaves the zero ones out of that order', () => {
    expect(outBySlices({ life: 0, poison: 2, damage: 0, forfeit: 1, unknown: 3 })).toEqual([
      { key: 'poison', label: 'Poison', value: 2, colour: 'var(--color-highlight)' },
      { key: 'forfeit', label: 'Forfeit', value: 1, colour: 'var(--color-line-strong)' },
      { key: 'unknown', label: 'Unknown', value: 3, colour: 'var(--color-ink-dim)' },
    ])
  })
  it('is empty when nothing was gone out by', () => {
    expect(outBySlices({ life: 0, poison: 0, damage: 0, forfeit: 0, unknown: 0 })).toEqual([])
  })
})

describe('the wins in the games the user started', () => {
  it('counts the wins of the games started, such as "5 of 9"', () => {
    expect(wonFirstText({ games: 9, wins: 5 })).toBe('5 of 9')
    expect(wonFirstText({ games: 1, wins: 0 })).toBe('0 of 1')
  })
  it('is nothing when no game was started', () => {
    expect(wonFirstText({ games: 0, wins: 0 })).toBeNull()
  })
})

describe('the games against them that neither won', () => {
  it('are the draws and the other players\u2019 wins', () => {
    expect(otherResults({ name: 'gus', games: 5, my_wins: 2, their_wins: 1, art: null })).toBe(2)
  })
  it('is nothing when every game was won by one side or the other', () => {
    expect(otherResults({ name: 'gus', games: 3, my_wins: 2, their_wins: 1, art: null })).toBe(0)
  })
  it('never goes below 0', () => {
    expect(otherResults({ name: 'gus', games: 2, my_wins: 2, their_wins: 1, art: null })).toBe(0)
  })
})

it('the last six months run over the year end, with none for a month without games', () => {
  const rows = [{ month: '2025-12', games: 3, wins: 1 }]
  const months = lastMonths(rows, 6, new Date('2026-02-15T12:00:00Z'))
  expect(months.map((m) => m.month)).toEqual(['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02'])
  expect(months[3]).toEqual(rows[0])
  expect(months[5]).toEqual({ month: '2026-02', games: 0, wins: 0 })
})
