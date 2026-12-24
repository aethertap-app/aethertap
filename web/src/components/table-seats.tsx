import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { SeatTile } from '@/components/seat-tile'
import { facingRotate, tableLayout, transposeLayout, type Game } from '@/lib/game'
import { holeInTile, tileCorners } from '@/lib/game-table'
import { holeRadius, hubSize, type Hole } from '@/lib/game-tile'
import { cn } from '@/lib/utils'

/** What a tile is told by whoever shows the table; the rest follows from the game. */
type TileControls = Pick<
  ComponentProps<typeof SeatTile>,
  | 'onPassTurn'
  | 'onOpenPanel'
  | 'onPress'
  | 'onTap'
  | 'onPressEnd'
  | 'onPressCancel'
  | 'onCounter'
  | 'countUp'
  | 'watching'
>

/** The seats of a game as the table draws them: one turned tile per seat and, in the round hole where they
 * meet, whatever `middle` draws at the size it is given. It fills the box it is put in. The table being
 * played and the one being watched are both this, so they always look the same. */
export function TableSeats({
  game,
  roll,
  lifeStarts,
  openPanels = {},
  screenCorners,
  controls,
  middle,
}: {
  game: Game
  /** The rolls shown in place of the life, or null while the life shows. */
  roll: { rolls: number[]; winner: number } | null
  lifeStarts: Record<number, number>
  openPanels?: Record<number, 'profile' | 'counters'>
  /** The radii of the screen's corners the tiles run into, top left then clockwise. */
  screenCorners: readonly number[]
  controls: TileControls
  middle: (size: number) => ReactNode
}) {
  // The screen's size, so the table follows it when it turns or resizes.
  const [viewport, setViewport] = useState(() =>
    typeof window === 'undefined' ? { w: 390, h: 844 } : { w: window.innerWidth, h: window.innerHeight },
  )
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // The hole cut out of the tiles where they meet, per seat: measured from the table.
  const [holes, setHoles] = useState<Record<number, Hole>>({})
  const gridRef = useRef<HTMLDivElement | null>(null)
  const cellRefs = useRef(new Map<number, HTMLDivElement | null>())

  const seatCount = game.seats.length
  const layout = tableLayout(game)
  // A table wider than tall (a tablet lying sideways, a desktop) draws the layout transposed, and
  // turns again when the screen turns.
  const landscape = viewport.w > viewport.h
  const drawn = useMemo(() => (layout !== null && landscape ? transposeLayout(layout) : layout), [layout, landscape])

  // The middle button's size, and the hole the tiles leave for it.
  const hub = hubSize(viewport.w, viewport.h)
  const holeR = holeRadius(hub)

  // The hole: its centre from each tile's top left corner in the tile's turned coordinates, via
  // holeInTile, which is all a tile needs to plan where its parts sit. The cells are read by
  // their layout box, which ignores the deal animation's transform, not their screen rectangle.
  useLayoutEffect(() => {
    if (typeof document === 'undefined' || !drawn) return
    const measure = () => {
      const grid = gridRef.current
      if (!grid) return
      // The grid is absolute, so it is each cell's offsetParent: the cell's offsets and half the
      // grid's client width both sit in its padding box coordinates.
      const cx = grid.clientWidth / 2
      const cy = grid.clientHeight / 2
      const next: Record<number, Hole> = {}
      for (let i = 0; i < seatCount; i++) {
        const cell = cellRefs.current.get(i)
        const place = drawn.seats[i]
        if (!cell || !place) continue
        // Every tile reads from the facing the game chose, else from its own layout turn.
        const rotate = facingRotate(game.facing, place.rotate)
        const box = { left: cell.offsetLeft, top: cell.offsetTop, width: cell.offsetWidth, height: cell.offsetHeight }
        const hole = holeInTile(box, { x: cx, y: cy }, rotate)
        const corners = tileCorners(box, { w: grid.clientWidth, h: grid.clientHeight }, rotate, screenCorners)
        next[i] = { ...hole, r: holeR, ...(corners.some((c) => c !== null) ? { corners } : {}) }
      }
      setHoles((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const grid = gridRef.current
    if (!grid) return
    const ro = new ResizeObserver(measure)
    ro.observe(grid)
    return () => ro.disconnect()
  }, [game.id, seatCount, drawn, game.facing, holeR, screenCorners])

  if (!layout || !drawn) return null
  return (
    <>
      <div
        ref={gridRef}
        className="absolute inset-0 grid gap-1.5 p-1.5"
        style={{
          // A wide row is shorter than a side row; transposed, the shares run along the columns.
          gridTemplateColumns: landscape
            ? [...layout.rowFr]
                .reverse()
                .map((f) => `${f}fr`)
                .join(' ')
            : `repeat(${drawn.cols}, 1fr)`,
          gridTemplateRows: landscape ? `repeat(${drawn.rows}, 1fr)` : layout.rowFr.map((f) => `${f}fr`).join(' '),
        }}
      >
        {game.seats.map((seat, i) => {
          const place = drawn.seats[i]
          if (!place) return null
          return (
            // New game: keyed by the game, so a new one deals its seats out one after another.
            <div
              key={`${game.id}-${i}`}
              ref={(el) => {
                cellRefs.current.set(i, el)
              }}
              className={cn('seat-deal relative', openPanels[i] !== undefined && 'z-20')}
              style={{ gridArea: place.area, containerType: 'size', '--i': i } as React.CSSProperties}
            >
              <SeatTile
                seat={seat}
                seats={game.seats}
                index={i}
                format={game.format}
                rotate={facingRotate(game.facing, place.rotate)}
                roll={roll?.rolls[i] ?? null}
                highest={roll !== null && roll.winner === i}
                // While a roll shows, every tile but the highest goes dark.
                dimmed={roll !== null && roll.winner !== i}
                waiting={!game.playing}
                active={game.active === i}
                turn={game.turn}
                lifeBefore={lifeStarts[i]}
                hole={holes[i] ?? null}
                monarch={game.monarch === i}
                initiative={game.initiative === i}
                openPanel={openPanels[i] ?? null}
                {...controls}
              />
            </div>
          )
        })}
      </div>
      {/* In the hole where the tiles meet, under every window. */}
      <div className="absolute top-1/2 left-1/2 z-25 -translate-x-1/2 -translate-y-1/2">{middle(hub)}</div>
    </>
  )
}
