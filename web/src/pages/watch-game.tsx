import { useQuery } from '@tanstack/react-query'
import { Eye, LogOut } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useParams } from 'react-router'

import { HubMark, Loading } from '@/components/aethertap'
import { TableSeats } from '@/components/table-seats'
import { Button } from '@/components/ui/button'
import { ApiError, api } from '@/lib/api'
import { formatLabel, readGame, winnerSeat, type Game } from '@/lib/game'
import { clockText, useScreenWakeLock, useWholeScreen } from '@/lib/game-table'
import { useLeaveTable } from '@/lib/leave-table'
import { useLifeStarts } from '@/lib/life-starts'
import { useLiveGames } from '@/lib/live-games'
import { holdDark } from '@/lib/look'

const none = () => {}
const WATCHING = {
  watching: true,
  countUp: false,
  onPassTurn: none,
  onOpenPanel: none,
  onPress: none,
  onTap: none,
  onPressEnd: none,
  onPressCancel: none,
  onCounter: none,
}

/** Someone else's game as it is played: the live table itself with nothing on it to tap, under a bar that
 * says whose game it is and holds the way out. */
export function WatchGame() {
  const { id = '' } = useParams<{ id: string }>()
  useLayoutEffect(holdDark, [])
  const watched = useQuery({
    queryKey: ['watch-game', id],
    queryFn: async () => readGame(await api<unknown>(`/api/games/live/${id}/watch`)),
    // A game that is gone stays gone; anything else is asked again.
    refetchInterval: (query) => (isGone(query.state.error) ? false : 2000),
    refetchIntervalInBackground: false,
    retry: false,
    gcTime: 0,
  })
  const game = watched.data ?? null
  const gone = isGone(watched.error) || watched.data === null
  // The list names the host until the game ends; whoever came from the Games page brought the name along.
  const { state } = useLocation() as { state: { host?: string } | null }
  const host = useLiveGames().data?.find((g) => g.device_id === id)?.host ?? state?.host
  useScreenWakeLock(!gone)
  const screenCorners = useWholeScreen(true)
  // The bar takes the top of the screen, so only the tiles' lower corners meet its curve.
  const corners = useMemo(() => [0, 0, screenCorners[2] ?? 0, screenCorners[3] ?? 0], [screenCorners])

  const { starts, note } = useLifeStarts()
  const before = useRef<Game | null>(null)
  useEffect(() => {
    if (game === null) return
    if (before.current !== null) note(before.current, game)
    before.current = game
  }, [game, note])

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (gone) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [gone])

  const leave = useLeaveTable()
  const winner = game === null ? null : winnerSeat(game)
  const layer = (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface font-sans text-ink">
      <header className="flex shrink-0 items-center gap-2.5 border-b border-line px-3.5 pt-[var(--edge-top)]">
        <Eye aria-hidden className="size-4.5 shrink-0 text-accent" />
        <div className="flex min-w-0 grow flex-col py-1.5 md:flex-row md:items-baseline md:gap-2.5">
          <h1 className="truncate text-sm font-semibold">
            {host ? `Watching ${host}\u2019s game` : 'Watching a game'}
          </h1>
          {game !== null ? (
            <p className="truncate text-xs text-ink-dim">
              {gone
                ? 'Ended'
                : watched.isError
                  ? 'No answer from the server, trying again'
                  : [
                      formatLabel(game.format),
                      `Turn ${game.turn}`,
                      clockText(game.started_at, now),
                      winner !== null
                        ? `${game.seats[winner]?.name} wins`
                        : game.playing
                          ? `${game.seats[game.active]?.name} to play`
                          : 'Not started yet',
                    ].join(' · ')}
            </p>
          ) : null}
        </div>
        <Button variant="outline" className="my-1.5 min-h-11 shrink-0" onClick={leave}>
          <LogOut />
          Leave
        </Button>
      </header>
      <div className="relative min-h-0 grow">
        {game !== null ? (
          <TableSeats
            game={game}
            roll={game.playing ? null : game.opening}
            lifeStarts={starts}
            screenCorners={corners}
            controls={WATCHING}
            middle={(size) => (
              <div
                aria-hidden
                className="grid place-items-center rounded-full border-2 border-accent bg-ground"
                style={{ width: size, height: size }}
              >
                <HubMark tapped={false} className="size-[82%]" />
              </div>
            )}
          />
        ) : null}
        {gone || (game === null && watched.isError) ? (
          <div className="absolute inset-0 z-40 flex items-center justify-center bg-surface/70 p-4">
            <div
              role="status"
              className="flex flex-col items-center gap-4 rounded-card border border-line bg-raised p-5 shadow-overlay"
            >
              <span className="text-center text-lg font-medium">
                {gone ? 'This game has ended' : 'No answer from the server, trying again'}
              </span>
              <Button onClick={leave}>Back to Games</Button>
            </div>
          </div>
        ) : game === null ? (
          <div className="absolute inset-0 grid place-items-center">
            <Loading label="Opening the game" />
          </div>
        ) : null}
      </div>
    </div>
  )
  // The layer is portalled to the body so it covers the sidebar; without a DOM it paints in place.
  return typeof document === 'undefined' ? layer : createPortal(layer, document.body)
}

/** Whether the server said no such game goes on. */
function isGone(error: unknown) {
  return error instanceof ApiError && error.status === 404
}
