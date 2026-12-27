/** New game: one screen, top to bottom. How many are playing, the format and the starting life,
 * the five facing buttons, and the layouts for that count drawn as tall pictures, with the facing
 * row above the pictures. Tapping a layout starts the game at once: every seat opens unclaimed,
 * named by its seat number, and a player claims it from the tile's Profile settings on the table.
 * Leaving the page drops the screen. */
import { Dices, Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { Page, PageHeader } from '@/components/layout'
import { Choice } from '@/components/choice'
import { MakeRoom } from '@/components/live-games'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, useMe } from '@/lib/api'
import {
  FORMATS,
  emptyAreas,
  facingRotate,
  layoutsFor,
  loadStored,
  markSent,
  newGame,
  pickDistinctColours,
  saveGame,
  startingLife,
  unclaimedSeats,
  writerId,
  type GameFacing,
  type GameFormat,
  type Layout,
} from '@/lib/game'
import { useLeaveTable } from '@/lib/leave-table'
import { atGameLimit, useLiveGames } from '@/lib/live-games'
import { cn } from '@/lib/utils'

/** The five facing buttons, a row above the picker: each tile reads from its own player's edge,
 * or from one edge of the screen. */
const FACINGS: readonly { value: GameFacing; label: string }[] = [
  { value: 'own', label: 'Read from each player\u2019s own edge' },
  { value: 0, label: 'Read from the bottom edge' },
  { value: 90, label: 'Read from the left edge' },
  { value: 180, label: 'Read from the top edge' },
  { value: 270, label: 'Read from the right edge' },
]

/** One layout as a tall picture: each seat's cell a raised plum tile on the dark panel,
 * an empty cell a dashed outline, the seat's number turned the way its tile will read for the chosen
 * facing, and no words under it: the name stays the button's accessible name only, so the pictures
 * show at once which way the tiles will read. Tapping it starts the game. */
export function LayoutPicture({
  layout,
  facing,
  disabled = false,
  onPick,
}: {
  layout: Layout
  facing: GameFacing
  disabled?: boolean
  onPick: () => void
}) {
  const empties = emptyAreas(layout)
  return (
    <button
      type="button"
      aria-label={`${layout.label}, ${layout.count} players. Start the game`}
      disabled={disabled}
      onClick={onPick}
      className="w-full rounded-xl border border-line-strong bg-surface p-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-accent enabled:hover:border-accent enabled:active:border-accent enabled:active:bg-accent/25 disabled:opacity-40"
    >
      <span
        className="grid w-full gap-1"
        style={{
          gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`,
          gridTemplateRows: layout.rowFr.map((f) => `minmax(0, ${f}fr)`).join(' '),
          // The picture stands as a phone lying flat holds its table: tall, wider than a side
          // column but not as tall as one column.
          aspectRatio: '1 / 1.6',
        }}
      >
        {layout.seats.map((s, i) => (
          <span
            key={i}
            className="grid place-items-center rounded-md border border-ink-faint/70 bg-raised text-lg font-semibold text-ink shadow-raised"
            style={{ gridArea: s.area }}
          >
            {/* The number turns the way the tile will read: the chosen facing, or the seat's own
                layout turn when it reads from its player's edge. */}
            <span
              aria-hidden
              className="motion-safe:transition-transform motion-safe:duration-200"
              style={{ display: 'inline-block', transform: `rotate(${facingRotate(facing, s.rotate)}deg)` }}
            >
              {i + 1}
            </span>
          </span>
        ))}
        {empties.map((area) => (
          <span
            key={area}
            aria-hidden
            className="rounded-md border border-dashed border-line-strong"
            style={{ gridArea: area }}
          />
        ))}
      </span>
    </button>
  )
}

/** One facing button: the own edge as a small 2 x 2 of the life, each turned to its own edge (top
 * 180, right 270, bottom 0, left 90), the rest the starting life turned one of the four ways. */
function FacingButton({
  value,
  label,
  life,
  on,
  onPick,
}: {
  value: GameFacing
  label: string
  life: number
  on: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        'grid h-13 place-items-center rounded-card border text-lg leading-none text-ink',
        on ? 'border-accent bg-accent/25 ring-1 ring-accent' : 'border-line-strong bg-surface hover:border-ink-faint',
      )}
    >
      {value === 'own' ? (
        <span aria-hidden className="grid size-10 grid-cols-2 grid-rows-2 place-items-center text-[0.625rem]">
          {[180, 270, 0, 90].map((deg) => (
            <span key={deg} style={{ display: 'inline-block', transform: `rotate(${deg}deg)` }}>
              {life}
            </span>
          ))}
        </span>
      ) : (
        <span aria-hidden style={{ display: 'inline-block', transform: `rotate(${value}deg)` }}>
          {life}
        </span>
      )}
    </button>
  )
}

export function GameWalk() {
  const me = useMe()
  const navigate = useNavigate()
  const location = useLocation()
  const [count, setCount] = useState(4)
  const [format, setFormat] = useState<GameFormat>('commander')
  const [life, setLife] = useState(startingLife('commander'))
  const [facing, setFacing] = useState<GameFacing>('own')
  const layouts = layoutsFor(count)
  // With no answer from the server the count is not known, and a game can still be started.
  const full = atGameLimit(useLiveGames().data ?? [])
  // At the limit Make room stands over the page until New game is pressed in it; closing it leaves.
  const [making, setMaking] = useState(false)
  if (full && !making) setMaking(true)
  const leave = useLeaveTable()
  const changeLife = (n: number) => setLife(Math.min(999, Math.max(1, Math.round(n))))

  /** What starting a layout does: deals the colours, builds the game with every seat unclaimed and
   * the opening high roll already rolled, keeps it on the device beside the other games, puts it on
   * the server at once, and opens the table at the game's own address. Without an answer from the
   * server the table still opens, and the table's sender keeps trying. Starting a new game no
   * longer asks to replace a stored one: the old game stays on the server and in Playing now. */
  const start = (layoutKey: string) => {
    const userId = me.data?.id
    if (userId === null || userId === undefined || full) return
    const game = {
      ...newGame(format, life, layoutKey, unclaimedSeats(count, pickDistinctColours(count))),
      facing,
    }
    saveGame(userId, game)
    // On the server at once: the answer's moment becomes the copy's base, and the copy is sent
    // while nothing has changed here since, so the table's sender does not send it again; with no
    // answer, the sender takes it over. No copy stored, a full storage: the send settles nothing.
    const changed = loadStored(userId, game.id)?.changed ?? 0
    void api<{ updated_at: number }>(`/api/games/live/${game.id}`, {
      method: 'PUT',
      body: { ...game, writer: writerId() },
    })
      .then((answer) => markSent(userId, game.id, answer.updated_at, changed))
      .catch(() => {})
    // The table takes New game's place in the history, carrying on the state New game was opened
    // with, so Back from the table lands on the page before New game and never on New game again.
    navigate(`/games/table/${game.id}`, { replace: true, state: location.state })
  }
  return (
    <Page>
      <PageHeader title="New game" icon={Dices} parent={{ label: 'Games', to: '/games' }} />
      {making ? <MakeRoom onNew={() => setMaking(false)} onClose={leave} /> : null}
      <div className="grid gap-6 lg:grid-cols-[21rem_minmax(0,1fr)] lg:items-start lg:gap-8">
        <section className="rounded-card border border-line bg-surface p-3 shadow-raised min-[360px]:p-4">
          <h2 id="players" className="mb-3 text-lg font-medium text-ink">
            How many are playing?
          </h2>
          <div role="group" aria-labelledby="players" className="grid grid-cols-5 gap-2">
            {[2, 3, 4, 5, 6].map((n) => (
              <Button
                key={n}
                variant="outline"
                aria-label={`${n} players`}
                aria-pressed={count === n}
                className={cn(
                  'aspect-square h-auto w-full max-w-15 justify-self-center rounded-full p-0 text-xl',
                  count === n && 'border-accent! bg-accent/25! ring-1 ring-accent',
                )}
                onClick={() => setCount(n)}
              >
                {n}
              </Button>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-line pt-4 text-sm text-ink-dim">
            <div className="min-w-0 space-y-1.5">
              <div aria-hidden>Format</div>
              <Choice
                label="Format"
                className="w-full px-2.5 text-sm text-ink data-[size=sm]:h-11.5"
                value={format}
                options={FORMATS}
                onChange={(v) => {
                  const next = v as GameFormat
                  setFormat(next)
                  // The starting life follows the format until the field is changed.
                  setLife(startingLife(next))
                }}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <label htmlFor="starting-life" className="block">
                Starting life
              </label>
              <div className="flex h-11.5 items-center rounded-md border border-input bg-input/30">
                <button
                  type="button"
                  aria-label="One less life"
                  className="grid h-full w-11 shrink-0 place-items-center text-accent-hi hover:text-ink disabled:opacity-30"
                  disabled={life <= 1}
                  onClick={() => changeLife(life - 1)}
                >
                  <Minus className="size-4" />
                </button>
                <Input
                  id="starting-life"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={999}
                  className="h-full min-w-0 [appearance:textfield] border-0 bg-transparent! px-0 text-center text-base font-semibold text-ink [&::-webkit-inner-spin-button]:appearance-none"
                  value={life}
                  onChange={(e) => {
                    const n = e.target.valueAsNumber
                    if (!Number.isNaN(n)) changeLife(n)
                  }}
                  // Tapping the field selects the number, as the life field on a tile does.
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  type="button"
                  aria-label="One more life"
                  className="grid h-full w-11 shrink-0 place-items-center text-accent-hi hover:text-ink disabled:opacity-30"
                  disabled={life >= 999}
                  onClick={() => changeLife(life + 1)}
                >
                  <Plus className="size-4" />
                </button>
              </div>
            </div>
          </div>
        </section>
        <section>
          <h2 id="seating" className="mb-3 text-lg font-medium text-ink">
            How do you sit?
          </h2>
          {/* The facing buttons in a row above the pictures. */}
          <div role="group" aria-labelledby="seating" className="grid max-w-84 grid-cols-5 gap-2 max-md:max-w-none">
            {FACINGS.map((f) => (
              <FacingButton
                key={f.value}
                value={f.value}
                label={f.label}
                life={life}
                on={facing === f.value}
                onPick={() => setFacing(f.value)}
              />
            ))}
          </div>
          <p className="mt-2 text-sm text-ink-dim">{FACINGS.find((f) => f.value === facing)?.label}</p>
          <p className="mt-4 mb-2.5 text-sm font-medium text-ink">Tap your table to start</p>
          {/* A count with two layouts shows them large; the others stand three across, narrow
              enough on a low screen that both rows fit a landscape tablet without scrolling. */}
          <div
            className={cn(
              'grid justify-center gap-2.5 md:justify-start md:gap-3.5',
              layouts.length < 3
                ? 'grid-cols-[repeat(2,minmax(0,10rem))]'
                : 'grid-cols-[repeat(3,minmax(0,max(6rem,16svh)))]',
            )}
          >
            {layouts.map((l, i) => (
              <div key={l.key} className="rise" style={{ '--i': i } as React.CSSProperties}>
                <LayoutPicture layout={l} facing={facing} disabled={full} onPick={() => start(l.key)} />
              </div>
            ))}
          </div>
        </section>
      </div>
    </Page>
  )
}
