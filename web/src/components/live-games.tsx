/** The games going on, on the Games page: the user's own, the one changed last large on top and all of them in one list under it; then everyone else's, to watch. Make room, the window New game opens at the limit, shows the same games. */

import { useMutation } from '@tanstack/react-query'
import { CloudOff, DoorOpen, Ellipsis, Eye, Flag, Swords, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { ArtImg } from '@/components/art-img'
import { EndGame } from '@/components/end-game'
import { Box, Segmented } from '@/components/layout'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { api, errorText, queryClient, useMe } from '@/lib/api'
import { CounterGlyph } from '@/lib/counter-glyph'
import { agoText } from '@/lib/dates'
import { DECK_FILTERS } from '@/lib/decks'
import { GAMES, clearGame, commanderText, formatLabel, loadGame } from '@/lib/game'
import type { GameFormat } from '@/lib/game'
import { GAME_STATS, winRateText } from '@/lib/game-stats'
import { endLiveGame } from '@/lib/game-sync'
import { clockText } from '@/lib/game-table'
import {
  LIVE_GAMES,
  LIVE_GAMES_MAX,
  atGameLimit,
  isMine,
  ordered,
  useLiveGames,
  type LiveGame,
  type LiveSeat,
} from '@/lib/live-games'
import { colourHex, seatPalette } from '@/lib/players'
import { cn } from '@/lib/utils'

/** What a card or a row can ask for; the windows and the calls live with the board, so a game that
 * moves between a card and a row while a window is open does not close it. */
interface LiveActions {
  resume: (game: LiveGame) => void
  end: (game: LiveGame) => void
  discard: (game: LiveGame) => void
  watch: (game: LiveGame) => void
}

/** Ending and discarding a game, with the windows that ask first: the same on the Games page and in Make
 * room. */
function useCloseGame() {
  const me = useMe()
  const [ending, setEnding] = useState<LiveGame | null>(null)
  const [discarding, setDiscarding] = useState<LiveGame | null>(null)
  const userId = me.data?.id ?? null
  /** Drops the device's working copy when it was this game, the game now gone from the server. */
  const dropWorkingCopy = (id: string) => {
    if (userId !== null && loadGame(userId, id) !== null) clearGame(userId, id)
  }
  const end = useMutation({
    mutationFn: ({ game, winner }: { game: LiveGame; winner: number | null }) => endLiveGame(userId, game, winner),
    onSuccess: (saved, { game }) => {
      // Kept on this device alone, the window stays to say so.
      if (saved !== null) setEnding(null)
      for (const queryKey of [LIVE_GAMES, GAMES, GAME_STATS]) void queryClient.invalidateQueries({ queryKey })
      dropWorkingCopy(game.device_id)
    },
  })
  const discard = useMutation({
    mutationFn: async (game: LiveGame) => {
      if (game.unsent) {
        // A game on this device alone: discarding removes its copy.
        if (userId !== null) clearGame(userId, game.device_id)
        return
      }
      return api<void>(`/api/games/live/${game.device_id}`, { method: 'DELETE' })
    },
    onSuccess: (_gone, game) => {
      void queryClient.invalidateQueries({ queryKey: LIVE_GAMES })
      dropWorkingCopy(game.device_id)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const windows = (
    <>
      <EndWindow
        key={ending?.device_id ?? ''}
        game={ending}
        busy={end.isPending}
        error={end.isError ? errorText(end.error) : null}
        kept={end.data === null}
        onSave={(winner) => ending && end.mutate({ game: ending, winner })}
        onClose={() => setEnding(null)}
      />
      <AlertDialog open={discarding !== null} onOpenChange={(open) => !open && setDiscarding(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this game?</AlertDialogTitle>
            <AlertDialogDescription>It is gone for good and saved nowhere.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => discarding && discard.mutate(discarding)}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
  return {
    end: (game: LiveGame) => {
      end.reset()
      setEnding(game)
    },
    discard: setDiscarding,
    windows,
  }
}

/** The user's own games, then the ones to watch; nothing at all while no game goes on. `brief` is Home's
 * panel: the first two of their own, to resume; watching, ending and discarding stay on the Games page. */
export function PlayingNow({ brief = false }: { brief?: boolean }) {
  const all = useLiveGames().data ?? []
  const games = ordered(all.filter(isMine))
  const others = all.filter((game) => !isMine(game))
  const navigate = useNavigate()
  const location = useLocation()
  const close = useCloseGame()
  const fromGames = location.pathname === '/games' && !new URLSearchParams(location.search).has('tab')
  const actions: LiveActions = {
    watch: (game) => navigate(`/games/watch/${game.device_id}`, { state: { fromGames, host: game.host } }),
    /** Resumes a game from any device: the table opens at its address, on the device's copy when
     * it has one and on the server's when it does not. Pressed on the Games page's Games tab, the
     * table carries the Games mark, so leaving it steps back over the table instead of piling a
     * second Games on top. */
    resume: (game) => {
      navigate(`/games/table/${game.device_id}`, fromGames ? { state: { fromGames: true } } : undefined)
    },
    end: close.end,
    discard: close.discard,
  }
  if ((brief ? games : all).length === 0) return null
  if (brief) {
    const shown = games.slice(0, 2)
    return (
      <Box title="Playing now" icon={Swords} count={games.length}>
        <div className="divide-y divide-line">
          {shown.map((game) => (
            <LiveCard key={game.device_id} game={game} resume={actions.resume} />
          ))}
        </div>
        {games.length > shown.length ? (
          <Link
            to="/games"
            className="flex min-h-11 items-center border-t border-line px-4 text-xs font-medium text-accent-hi hover:underline"
          >
            {games.length - shown.length} more on Games
          </Link>
        ) : null}
      </Box>
    )
  }
  const latest = games[0]
  return (
    <>
      {latest ? (
        <section aria-label="Playing now" className="space-y-4 md:space-y-6">
          <LargeGame game={latest} actions={actions} />
          <Card className="gap-0 overflow-hidden py-0 shadow-raised">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-raised/40 px-4 py-2.5">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
                <span aria-hidden className="size-2.5 rounded-full bg-good" />
                Playing now
                <span className="text-sm text-highlight">{games.length}</span>
              </h2>
              <GameCount hosted={games.filter((game) => game.is_host).length} />
            </div>
            <ul className="divide-y divide-line">
              {games.map((game) => (
                <LiveRow key={game.device_id} game={game} actions={actions} />
              ))}
            </ul>
          </Card>
        </section>
      ) : null}
      {others.length > 0 ? <SpectateGames games={others} actions={actions} /> : null}
      {close.windows}
    </>
  )
}

/** Other people's games, to watch: about six rows, the rest scrolling inside the box, so many games never
 * push the page's own content away. */
function SpectateGames({ games, actions }: { games: LiveGame[]; actions: LiveActions }) {
  const [format, setFormat] = useState<(typeof DECK_FILTERS)[number]['value']>('all')
  const shown = format === 'all' ? games : games.filter((game) => game.format === format)
  return (
    <Box
      title="Spectate games"
      icon={Eye}
      count={games.length}
      aside={<Segmented label="Format" value={format} options={DECK_FILTERS} onChange={setFormat} />}
    >
      {shown.length > 0 ? (
        <ul className="max-h-[27rem] divide-y divide-line overflow-y-auto lg:max-h-[21.5rem]">
          {shown.map((game) => (
            <LiveRow key={game.device_id} game={game} actions={actions} />
          ))}
        </ul>
      ) : (
        <p className="p-4 text-sm text-ink-dim">No {formatLabel(format as GameFormat)} game going on</p>
      )}
    </Box>
  )
}

/** The running clock: the game's length as text, holding its own second, so a card or a row draws
 * the time alone and nothing beside it redraws each second. */
export function GameClock({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return <>{clockText(startedAt, now)}</>
}

/** A game's line: its format, how long it has gone on, its turn and, where there is room, who is to
 * play. The clock holds its own second, so the line draws around it. */
function LiveLine({ game, whose }: { game: LiveGame; whose: boolean }) {
  const name = game.seats[game.active]?.name
  return (
    <>
      {formatLabel(game.format as GameFormat)} · <GameClock startedAt={game.started_at} /> · Turn {game.turn}
      {whose && name ? ` · ${name} to play` : ''}
    </>
  )
}

/** Marks a game whose last changes the server does not have yet. */
function NotSent() {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-wait">
      <CloudOff className="size-3.5" aria-hidden />
      Not sent yet
    </span>
  )
}

/** How many games the user hosts, as a bar of ten, amber for each one past it. */
function GameCount({ hosted }: { hosted: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div aria-hidden className="flex flex-wrap gap-1">
        {Array.from({ length: Math.max(LIVE_GAMES_MAX, hosted) }, (_, i) => (
          <span
            key={i}
            className={cn(
              'h-2 w-4 rounded-[3px] md:w-5.5',
              i >= hosted ? 'bg-line' : i < LIVE_GAMES_MAX ? 'bg-accent' : 'bg-wait',
            )}
          />
        ))}
      </div>
      <span className={cn('text-xs font-medium', hosted > LIVE_GAMES_MAX ? 'text-wait' : 'text-ink-dim')}>
        {hosted} of {LIVE_GAMES_MAX}
      </span>
    </div>
  )
}

/** The game changed last, large: whose turn it is, every seat as a tile and what can be done with it. The
 * host resumes it from any device; the host or an admin ends it, keeping it, or discards it. */
function LargeGame({ game, actions }: { game: LiveGame; actions: LiveActions }) {
  const name = game.seats[game.active]?.name
  return (
    <Card className="min-w-0 gap-4 p-3.5 shadow-raised md:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-50 grow space-y-1">
          <p className="text-lg font-semibold text-ink md:text-xl">
            Turn {game.turn}
            {name ? `, ${name} to play` : ''}
          </p>
          <p className="text-xs text-ink-dim">
            {formatLabel(game.format as GameFormat)} · <GameClock startedAt={game.started_at} />
            {game.is_host ? '' : ` · Hosted by ${game.host}`}
          </p>
          {game.pending || game.unsent ? <NotSent /> : null}
        </div>
        {game.is_host || game.can_close ? (
          <div className="flex gap-2 max-md:w-full">
            {game.is_host ? (
              <Button className="min-h-11 grow px-7" onClick={() => actions.resume(game)}>
                Resume
              </Button>
            ) : null}
            {game.can_close ? <CloseButtons game={game} actions={actions} /> : null}
          </div>
        ) : null}
      </div>
      <SeatTiles game={game} large className="grid-cols-2 gap-2.5 lg:grid-cols-4" />
    </Card>
  )
}

function CloseButtons({ game, actions }: { game: LiveGame; actions: Pick<LiveActions, 'end' | 'discard'> }) {
  return (
    <>
      <Button variant="outline" className="min-h-11 px-3.5" onClick={() => actions.end(game)}>
        End
      </Button>
      <Button
        variant="outline"
        className="min-h-11 px-3.5 text-bad hover:text-bad"
        onClick={() => actions.discard(game)}
      >
        Discard
      </Button>
    </>
  )
}

function SeatTiles({ game, large = false, className }: { game: LiveGame; large?: boolean; className: string }) {
  // The seats' colours spread against each other, so no two tiles at the table sit close in hue.
  const palette = seatPalette(game.seats)
  return (
    <ul className={cn('grid grow content-start', className)}>
      {game.seats.map((seat, i) => (
        <SeatTile
          key={i}
          seat={seat}
          colour={palette[i] ?? colourHex(seat.colour)}
          active={i === game.active}
          large={large}
        />
      ))}
    </ul>
  )
}

/** One game in Home's panel, which draws the box: its line, its seats and Resume. */
function LiveCard({ game, resume }: { game: LiveGame; resume: (game: LiveGame) => void }) {
  return (
    <div className="min-w-0 space-y-3 p-3.5">
      <div className="text-xs">
        <p className="text-ink-dim">
          <LiveLine game={game} whose />
        </p>
        <p className="text-ink-faint">{game.is_host ? 'You host it' : `Hosted by ${game.host}`}</p>
        {game.pending || game.unsent ? <NotSent /> : null}
      </div>
      <SeatTiles game={game} className="grid-cols-2 gap-1.5 md:max-xl:grid-cols-4" />
      {game.is_host ? (
        <Button className="w-full pointer-coarse:min-h-11" onClick={() => resume(game)}>
          Resume
        </Button>
      ) : null}
    </div>
  )
}

/** One seat as a tile edged in its colour: the name, the life, Turn on whoever is to play, Out on a
 * player who is out, the counters above 0, and, where the seat sits a user with saved games, a chip
 * in the tile's top corner with the user's win percentage and, under the tile, the commander's name
 * and the record as "12 W / 5 L". The commander's art fills the tile, darkened so the words read,
 * and grey once the player is out. */
function SeatTile({
  seat,
  colour,
  active,
  large,
}: {
  seat: LiveSeat
  colour: string
  active: boolean
  large: boolean
}) {
  const counters = seat.counters.filter((c) => c.value > 0)
  const commanders = commanderText(seat.commanders)
  // A user with saved games carries their record; a guest, an unclaimed seat, or one with none
  // carries nothing, and never a zero percentage.
  const record =
    seat.games !== null && seat.wins !== null && seat.games > 0 ? { games: seat.games, wins: seat.wins } : null
  const winRate = record ? winRateText(record.wins, record.games) : null
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <div
        title={commanders || undefined}
        className="relative isolate min-w-0 overflow-hidden rounded-lg border-2"
        style={{ borderColor: colour }}
      >
        <span aria-hidden className="absolute inset-0 -z-10" style={{ backgroundColor: colour }} />
        {seat.art ? (
          <span aria-hidden className="absolute inset-0 -z-10">
            <ArtImg src={seat.art} window="seat" className={cn('size-full object-cover', seat.out && 'grayscale')} />
          </span>
        ) : null}
        <span aria-hidden className={cn('absolute inset-0 -z-10', seat.art ? 'bg-surface/62' : 'bg-surface/75')} />
        <div className={cn('flex h-full min-h-14 flex-col', large ? 'gap-2.5 px-3.5 py-3' : 'gap-0.5 px-2 py-1.5')}>
          <div className="flex items-center gap-1">
            <span className="min-w-0 grow truncate text-xs font-semibold text-ink">{seat.name}</span>
            {seat.out ? (
              <span className="text-2xs text-ink-dim">Out</span>
            ) : active ? (
              <Badge className="px-1.5 py-0 text-2xs">Turn</Badge>
            ) : null}
            {winRate !== null ? (
              <Badge className="border-line bg-surface/80 px-1.5 py-0 text-2xs font-semibold text-highlight">
                {winRate}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-end justify-between gap-x-2">
            <span
              className={cn(
                'leading-none font-bold',
                large ? 'text-[2.75rem]' : 'text-2xl',
                seat.out ? 'text-ink-dim line-through' : 'text-ink',
              )}
            >
              {seat.life}
            </span>
            {counters.length > 0 ? (
              <span className="flex flex-wrap items-center gap-x-1.5">
                {counters.map((c) => (
                  <span
                    key={`${c.kind}-${c.name}`}
                    role="img"
                    className="flex items-center gap-0.5 text-2xs text-ink"
                    aria-label={`${c.kind === 'custom' ? c.name : c.kind}: ${c.value}`}
                  >
                    <CounterGlyph kind={c.kind} size="0.75rem" />
                    <span>{c.value}</span>
                  </span>
                ))}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      {commanders ? (
        <p className="min-w-0 truncate text-xs text-ink-dim" title={commanders}>
          {commanders}
        </p>
      ) : null}
      {record ? (
        <p className="text-2xs text-ink-faint">
          {record.wins} W / {record.games - record.wins} L
        </p>
      ) : null}
    </li>
  )
}

/** One game as a row: its line, its seats as chips, and what can be done with it. The user's own say when they
 * last changed; the ones to watch say whose they are. */
function LiveRow({ game, actions }: { game: LiveGame; actions: LiveActions }) {
  const mine = isMine(game)
  const host = `Hosted by ${game.host}`
  return (
    <li className="flex min-h-14 items-center gap-2 py-2 pr-2 pl-4 lg:gap-4">
      <div className="min-w-0 grow space-y-1.5 lg:flex lg:items-center lg:gap-4 lg:space-y-0">
        <p className="text-xs text-ink-dim lg:w-56 lg:shrink-0">
          <LiveLine game={game} whose={false} />
          {game.stalled && !mine ? <span className="text-wait"> · No change for a day</span> : null}
          {game.is_host ? null : (
            <span className={cn('text-ink-faint', !mine && 'lg:hidden')}>
              {' · '}
              <span className="whitespace-nowrap">{host}</span>
            </span>
          )}
          {game.pending || game.unsent ? (
            <span className="mt-1 block">
              <NotSent />
            </span>
          ) : null}
        </p>
        <SeatChips game={game} />
        <p className="w-32 shrink-0 truncate text-xs text-ink-faint max-lg:hidden">
          {mine ? agoText(game.updated_at / 1000) : host}
        </p>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1 lg:w-32">
        {game.is_host ? (
          <Button size="sm" className="pointer-coarse:min-h-11" onClick={() => actions.resume(game)}>
            Resume
          </Button>
        ) : mine ? null : (
          <Button
            size="sm"
            variant="outline"
            className="max-lg:px-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            aria-label={`Watch ${game.host}\u2019s game`}
            onClick={() => actions.watch(game)}
          >
            <Eye />
            <span className="max-lg:hidden">Watch</span>
          </Button>
        )}
        {game.can_close ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="pointer-coarse:size-11"
                aria-label="End or discard this game"
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-36">
              <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => actions.end(game)}>
                <Flag />
                End
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                className="pointer-coarse:min-h-11"
                onSelect={() => actions.discard(game)}
              >
                <Trash2 />
                Discard
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </li>
  )
}

/** The seats as chips in their colours, a dot on whoever is to play. */
function SeatChips({ game }: { game: LiveGame }) {
  const palette = seatPalette(game.seats)
  return (
    <ul className="flex min-w-0 flex-wrap gap-1.5 lg:grow">
      {game.seats.map((seat, i) => {
        const colour = palette[i] ?? colourHex(seat.colour)
        return (
          <li
            key={i}
            className="flex h-7 max-w-full items-center gap-1.5 rounded-md border px-2 text-xs"
            style={{ borderColor: colour, backgroundColor: `color-mix(in oklab, ${colour} 22%, transparent)` }}
          >
            <span className="min-w-0 truncate font-medium text-ink">{seat.name}</span>
            <span className={cn('font-bold', seat.out ? 'text-ink-faint line-through' : 'text-ink')}>{seat.life}</span>
            {i === game.active && !seat.out ? (
              <span role="img" aria-label="Their turn" className="size-1.5 shrink-0 rounded-full bg-accent-hi" />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** A window that stays a small one on a phone too, over what it asks about. It keeps clear of the
 * notches itself, so nothing inside makes room for them again. */
const SMALL_WINDOW =
  '[--edge-bottom:0px] [--edge-top:0px] max-h-[calc(100svh-2rem-2*max(env(safe-area-inset-top,0px),env(safe-area-inset-bottom,0px)))] max-md:top-1/2 max-md:left-1/2 max-md:h-auto max-md:max-w-[calc(100%-2rem)]! max-md:-translate-x-1/2 max-md:-translate-y-1/2 max-md:rounded-lg'

/** What New game opens when the user hosts as many games as may run: end or discard some of them, the oldest
 * change first, and New game works again. */
export function MakeRoom({ onNew, onClose }: { onNew: () => void; onClose: () => void }) {
  const hosted = (useLiveGames().data ?? [])
    .filter((game) => game.is_host)
    .toSorted((a, b) => a.updated_at - b.updated_at)
  const close = useCloseGame()
  const over = hosted.length - LIVE_GAMES_MAX + 1
  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent
          icon={DoorOpen}
          title="Make room"
          className={cn('sm:max-w-md', SMALL_WINDOW)}
          bodyClassName="gap-0 overflow-hidden p-0 max-md:pb-0"
          aria-describedby={undefined}
        >
          <div className="shrink-0 space-y-3 border-b border-line p-3.5">
            <p className="text-sm text-ink-dim">
              {over > 0
                ? `Ten games can run at once. End or discard ${over} to start another.`
                : 'There is room for another game.'}
            </p>
            <GameCount hosted={hosted.length} />
          </div>
          <ul className="min-h-0 divide-y divide-line overflow-y-auto">
            {hosted.map((game) => (
              <li key={game.device_id} className="space-y-2 px-3.5 py-2.5">
                <p className="text-xs text-ink-dim">
                  <LiveLine game={game} whose={false} /> · {agoText(game.updated_at / 1000)}
                </p>
                <SeatChips game={game} />
                <div className="flex gap-1.5">
                  <CloseButtons game={game} actions={close} />
                </div>
              </li>
            ))}
          </ul>
          <div className="shrink-0 border-t border-line p-3">
            <Button className="min-h-11 w-full" disabled={atGameLimit(hosted)} onClick={onNew}>
              New game
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {close.windows}
    </>
  )
}

/** The window End opens on the Games page: the table's own End game, in a window of the app. */
function EndWindow({
  game,
  busy,
  error,
  kept,
  onSave,
  onClose,
}: {
  game: LiveGame | null
  busy: boolean
  error: string | null
  kept: boolean
  onSave: (winner: number | null) => void
  onClose: () => void
}) {
  return (
    <Dialog open={game !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        icon={Flag}
        title="End game"
        className={cn('sm:max-w-sm', SMALL_WINDOW)}
        bodyClassName="gap-0 overflow-hidden p-0 max-md:pb-0"
        aria-describedby={undefined}
      >
        <EndGame seats={game?.seats ?? []} busy={busy} error={error} kept={kept} onSave={onSave} onDone={onClose} />
      </DialogContent>
    </Dialog>
  )
}
