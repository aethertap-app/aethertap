import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SeatTile } from '@/components/seat-tile'
import {
  changePoison,
  addCounter,
  newGame,
  pickDistinctColours,
  setOut,
  startGame,
  unclaimedSeats,
  type Game,
} from '@/lib/game'

const none = () => {}

function tile(game: Game, watching: boolean): string {
  return renderToStaticMarkup(
    <SeatTile
      seat={game.seats[0]!}
      seats={game.seats}
      index={0}
      format={game.format}
      rotate={180}
      roll={null}
      countUp={false}
      highest={false}
      dimmed={false}
      waiting={false}
      active
      turn={6}
      onPassTurn={none}
      lifeBefore={undefined}
      hole={null}
      monarch
      initiative={false}
      openPanel={null}
      onOpenPanel={none}
      onPress={none}
      onTap={none}
      onPressEnd={none}
      onPressCancel={none}
      onCounter={none}
      watching={watching}
    />,
  )
}

/** What the tile is drawn with, whoever looks: its edge, its turn and its life. */
const DRAWN = ['data-line="player"', 'rotate(180deg)', '>40<', '>Player 1<']

describe('a tile someone watches', () => {
  const game = startGame(newGame('commander', 40, 'two-facing', unclaimedSeats(2, pickDistinctColours(2))))

  it('is drawn as at the table, with nothing on it to tap', () => {
    const played = tile(game, false)
    const watched = tile(game, true)
    for (const part of DRAWN) {
      expect(played).toContain(part)
      expect(watched).toContain(part)
    }
    expect(played).toContain('data-life')
    expect(watched).toContain('inert')
    for (const control of ['data-life', 'Pass the turn', 'Pass turn', 'aria-label="Counters for'])
      expect(watched).not.toContain(control)
    expect(watched).toContain('Turn 6')
  })

  it('says its life, turn and counters to a screen reader', () => {
    const watched = tile(changePoison(addCounter(game, 0, 'poison'), 0, 2), true)
    expect(watched).toContain('Player 1, 40 life, their turn, turn 6, Monarch, Poison 2')
  })

  it('offers no way back in for a dead player, and no death to declare', () => {
    expect(tile(setOut(game, 0, true), false)).toContain('Revive')
    expect(tile(setOut(game, 0, true), true)).not.toContain('Revive')
    const low = { ...game, seats: game.seats.map((s) => ({ ...s, life: 0 })) }
    expect(tile(low, false)).toContain('Declare death')
    expect(tile(low, true)).not.toContain('Declare death')
  })
})
