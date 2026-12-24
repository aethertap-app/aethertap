/** The games going on, on the Games page: the user's own under Playing now, the first four as cards and the rest as short rows, those with no change for a day last; then everyone else's, to watch. */

import { useMutation } from '@tanstack/react-query'
import { Ellipsis, Eye, Flag, Swords, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { ArtImg } from '@/components/art-img'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { api, errorText, queryClient, useMe } from '@/lib/api'
import { CounterGlyph } from '@/lib/counter-glyph'
import { GAMES, clearGame, commanderText, formatLabel, loadGame, readGame, saveGame } from '@/lib/game'
import type { GameFormat, SavedGame } from '@/lib/game'
import { GAME_STATS, winRateText } from '@/lib/game-stats'
import { clockText } from '@/lib/game-table'
import { LIVE_GAMES, arrangeLive, isMine, useLiveGames, type LiveGame, type LiveSeat } from '@/lib/live-games'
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

/** The user's own games, then the ones to watch; nothing at all while no game goes on. `brief` is Home's
 * panel: the first two of their own, to resume; watching, ending and discarding stay on the Games page. */
export function PlayingNow({ brief = false }: { brief?: boolean }) {
  const all = useLiveGames().data ?? []
  const games = all.filter(isMine)
  const others = all.filter((game) => !isMine(game))
  const me = useMe()
  const navigate = useNavigate()
  const location = useLocation()
  const [ending, setEnding] = useState<LiveGame | null>(null)
  const [discarding, setDiscarding] = useState<LiveGame | null>(null)
  const now = useClock((brief ? games : all).length > 0)
  /** Drops the device's working copy when it was this game, the game now gone from the server. */
  const dropWorkingCopy = (id: string) => {
    const username = me.data?.username
    if (username && loadGame(username)?.id === id) clearGame(username)
  }
  const end = useMutation({
    mutationFn: ({ game, winner }: { game: LiveGame; winner: number | null }) =>
      api<SavedGame>(`/api/games/live/${game.device_id}/end`, { method: 'POST', body: { winner } }),
    onSuccess: (_saved, { game }) => {
      setEnding(null)
      for (const queryKey of [LIVE_GAMES, GAMES, GAME_STATS]) void queryClient.invalidateQueries({ queryKey })
      dropWorkingCopy(game.device_id)
    },
  })
  const discard = useMutation({
    mutationFn: (game: LiveGame) => api<void>(`/api/games/live/${game.device_id}`, { method: 'DELETE' }),
    onSuccess: (_gone, game) => {
      void queryClient.invalidateQueries({ queryKey: LIVE_GAMES })
      dropWorkingCopy(game.device_id)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const fromGames = location.pathname === '/games' && !new URLSearchParams(location.search).has('tab')
  const actions: LiveActions = {
    watch: (game) => navigate(`/games/watch/${game.device_id}`, { state: { fromGames, host: game.host } }),
    /** Resumes a game from any device: its full state is fetched at its address, stored here, and
     * the table opens on it. Pressed on the Games page's Games tab, the table carries the Games
     * mark, so leaving it steps back over the table instead of piling a second Games on top. */
    resume: (game) => {
      const username = me.data?.username
      if (!username) return
      void (async () => {
        try {
          const full = readGame(await api<unknown>(`/api/games/live/${game.device_id}`))
          if (full === null) {
            toast.error('This game is no longer going on')
            return
          }
          saveGame(username, full)
          navigate(`/games/table/${game.device_id}`, fromGames ? { state: { fromGames: true } } : undefined)
        } catch (error) {
          toast.error(errorText(error))
        }
      })()
    },
    end: (game) => {
      end.reset()
      setEnding(game)
    },
    discard: setDiscarding,
  }
  const { cards, rows, stalledCards, stalledRows } = arrangeLive(games)
  const stalled = stalledCards.length + stalledRows.length
  if ((brief ? games : all).length === 0) return null
  if (brief) {
    const shown = [...cards, ...rows, ...stalledCards, ...stalledRows].slice(0, 2)
    return (
      <Box title="Playing now" icon={Swords} count={games.length}>
        <div className="divide-y divide-line">
          {shown.map((game) => (
            <LiveCard key={game.device_id} game={game} now={now} actions={actions} brief />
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
  return (
    <>
      {games.length > 0 ? (
        <section aria-label="Playing now" className="space-y-3">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-ink">
            <span aria-hidden className="size-2.5 rounded-full bg-good" />
            Playing now
            <span className="text-sm text-highlight">{games.length}</span>
          </h2>
          {cards.length > 0 ? (
            <div className="grid gap-3 md:grid-cols-2 md:gap-4 xl:grid-cols-4">
              {cards.map((game) => (
                <LiveCard key={game.device_id} game={game} now={now} actions={actions} />
              ))}
            </div>
          ) : null}
          {rows.length > 0 ? <LiveRows title={`${rows.length} more`} games={rows} now={now} actions={actions} /> : null}
          {stalled > 0 ? (
            <>
              <h3 className="pt-1 text-xs font-medium text-wait">No change for a day · {stalled}</h3>
              {stalledCards.length > 0 ? (
                <div className="grid gap-3 md:grid-cols-2 md:gap-4 xl:grid-cols-4">
                  {stalledCards.map((game) => (
                    <LiveCard key={game.device_id} game={game} now={now} actions={actions} />
                  ))}
                </div>
              ) : null}
              {stalledRows.length > 0 ? <LiveRows games={stalledRows} now={now} actions={actions} /> : null}
            </>
          ) : null}
        </section>
      ) : null}
      {others.length > 0 ? <SpectateGames games={others} now={now} actions={actions} /> : null}
      <EndWindow
        key={ending?.device_id ?? ''}
        game={ending}
        busy={end.isPending}
        error={end.isError ? errorText(end.error) : null}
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
}

const FORMATS = [
  { value: 'all', label: 'All' },
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
] as const

/** Other people's games, to watch: about six rows, the rest scrolling inside the box, so many games never
 * push the page's own content away. */
function SpectateGames({ games, now, actions }: { games: LiveGame[]; now: number; actions: LiveActions }) {
  const [format, setFormat] = useState<(typeof FORMATS)[number]['value']>('all')
  const shown = format === 'all' ? games : games.filter((game) => game.format === format)
  return (
    <Box
      title="Spectate games"
      icon={Eye}
      count={games.length}
      aside={<Segmented label="Format" value={format} options={FORMATS} onChange={setFormat} />}
    >
      {shown.length > 0 ? (
        <ul className="max-h-[27rem] divide-y divide-line overflow-y-auto lg:max-h-[21.5rem]">
          {shown.map((game) => (
            <LiveRow key={game.device_id} game={game} now={now} actions={actions} />
          ))}
        </ul>
      ) : (
        <p className="p-4 text-sm text-ink-dim">No {formatLabel(format as GameFormat)} game going on</p>
      )}
    </Box>
  )
}

/** The moment now, ticking each second while a game goes on, so the lengths run. */
function useClock(on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

/** A game's line: its format, how long it has gone on, its turn and, where there is room, who is to
 * play. */
function liveLine(game: LiveGame, now: number, whose: boolean) {
  const line = `${formatLabel(game.format as GameFormat)} · ${clockText(game.started_at, now)} · Turn ${game.turn}`
  const name = game.seats[game.active]?.name
  return whose && name ? `${line} · ${name} to play` : line
}

/** One game going on as a card: its line, its host, and every seat as a tile. The host resumes it
 * from any device; the host or an admin ends it, keeping it, or discards it. */
function LiveCard({
  game,
  now,
  actions,
  brief = false,
}: {
  game: LiveGame
  now: number
  actions: LiveActions
  /** Inside Home's panel, which draws the box: only Resume is offered. */
  brief?: boolean
}) {
  // The seats' colours spread against each other, so no two tiles at the table sit close in hue.
  const palette = seatPalette(game.seats)
  return (
    <Card className={cn('min-w-0 gap-3 p-3.5', brief ? 'rounded-none border-0' : 'shadow-raised')}>
      <div className="text-xs">
        <p className="text-ink-dim">{liveLine(game, now, true)}</p>
        <p className="text-ink-faint">{game.is_host ? 'You host it' : `Hosted by ${game.host}`}</p>
      </div>
      <ul className={cn('grid grow grid-cols-2 content-start gap-1.5', brief && 'md:max-xl:grid-cols-4')}>
        {game.seats.map((seat, i) => (
          <SeatTile key={i} seat={seat} colour={palette[i] ?? colourHex(seat.colour)} active={i === game.active} />
        ))}
      </ul>
      {game.is_host || (game.can_close && !brief) ? (
        <div className="flex flex-wrap gap-1.5 2xl:gap-2">
          {game.is_host ? (
            <Button className="grow px-2 pointer-coarse:min-h-11" onClick={() => actions.resume(game)}>
              Resume
            </Button>
          ) : null}
          {game.can_close && !brief ? (
            <>
              <Button
                variant="outline"
                className={cn('px-2.5 2xl:px-3 pointer-coarse:min-h-11', !game.is_host && 'grow')}
                onClick={() => actions.end(game)}
              >
                End
              </Button>
              <Button
                variant="outline"
                className={cn(
                  'px-2.5 text-bad hover:text-bad 2xl:px-3 pointer-coarse:min-h-11',
                  !game.is_host && 'grow',
                )}
                onClick={() => actions.discard(game)}
              >
                Discard
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}

/** One seat as a tile edged in its colour: the name, the life, Turn on whoever is to play, Out on a
 * player who is out, the counters above 0, and, where the seat sits a user with saved games, a chip
 * in the tile's top corner with the user's win percentage and, under the tile, the commander's name
 * and the record as "12 W / 5 L". The commander's art fills the tile, darkened so the words read,
 * and grey once the player is out. */
function SeatTile({ seat, colour, active }: { seat: LiveSeat; colour: string; active: boolean }) {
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
        <div className="flex h-full min-h-14 flex-col gap-0.5 px-2 py-1.5">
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
              className={cn('text-2xl leading-none font-bold', seat.out ? 'text-ink-dim line-through' : 'text-ink')}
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

/** The games past the third, one short row each: no art, the seats as chips. */
function LiveRows({
  title,
  games,
  now,
  actions,
}: {
  title?: string
  games: LiveGame[]
  now: number
  actions: LiveActions
}) {
  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-raised">
      {title ? (
        <h3 className="border-b border-line bg-raised/40 px-4 py-2 text-xs font-medium text-ink-dim">{title}</h3>
      ) : null}
      <ul className="divide-y divide-line">
        {games.map((game) => (
          <LiveRow key={game.device_id} game={game} now={now} actions={actions} />
        ))}
      </ul>
    </Card>
  )
}

function LiveRow({ game, now, actions }: { game: LiveGame; now: number; actions: LiveActions }) {
  const palette = seatPalette(game.seats)
  const host = game.is_host ? 'You host it' : `Hosted by ${game.host}`
  return (
    <li className="flex min-h-14 items-center gap-2 py-2 pr-2 pl-4 lg:gap-4">
      <div className="min-w-0 grow space-y-1.5 lg:flex lg:items-center lg:gap-4 lg:space-y-0">
        <p className="text-xs text-ink-dim lg:w-56 lg:shrink-0">
          {liveLine(game, now, false)}
          {game.stalled && !isMine(game) ? <span className="text-wait"> · No change for a day</span> : null}
          <span className="text-ink-faint lg:hidden">
            {' · '}
            <span className="whitespace-nowrap">{host}</span>
          </span>
        </p>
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
                <span className={cn('font-bold', seat.out ? 'text-ink-faint line-through' : 'text-ink')}>
                  {seat.life}
                </span>
                {i === game.active && !seat.out ? (
                  <span role="img" aria-label="Their turn" className="size-1.5 shrink-0 rounded-full bg-accent-hi" />
                ) : null}
              </li>
            )
          })}
        </ul>
        <p className="w-32 shrink-0 truncate text-xs text-ink-faint max-lg:hidden">{host}</p>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1 lg:w-32">
        {game.is_host ? (
          <Button size="sm" className="pointer-coarse:min-h-11" onClick={() => actions.resume(game)}>
            Resume
          </Button>
        ) : isMine(game) ? null : (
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

/** The window End opens: who won, or a draw, then Save, which ends the game and keeps it. */
function EndWindow({
  game,
  busy,
  error,
  onSave,
  onClose,
}: {
  game: LiveGame | null
  busy: boolean
  error: string | null
  onSave: (winner: number | null) => void
  onClose: () => void
}) {
  // The chosen outcome: a seat's number, "draw", or nothing picked yet.
  const [picked, setPicked] = useState('')
  const palette = seatPalette(game?.seats ?? [])
  const choice =
    'flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-line px-3 text-sm font-normal text-ink transition-colors hover:bg-accent-bg has-data-[state=checked]:border-accent has-data-[state=checked]:bg-accent/20'
  return (
    <AlertDialog open={game !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>End the game</AlertDialogTitle>
          <AlertDialogDescription className="sr-only">Who won, or a draw.</AlertDialogDescription>
        </AlertDialogHeader>
        <RadioGroup aria-label="Who won" className="gap-2" value={picked} onValueChange={setPicked}>
          {game?.seats.map((seat, i) => (
            <Label key={i} className={choice}>
              <RadioGroupItem value={String(i)} />
              <span
                aria-hidden
                className="size-3 shrink-0 rounded-full"
                style={{ backgroundColor: palette[i] ?? colourHex(seat.colour) }}
              />
              <span className="min-w-0 truncate">{seat.name} wins</span>
            </Label>
          ))}
          <Label className={choice}>
            <RadioGroupItem value="draw" />
            Draw
          </Label>
        </RadioGroup>
        {error ? <p className="text-xs text-bad">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* The window closes once the server kept the game, so a refusal can be read. */}
          <AlertDialogAction
            disabled={picked === '' || busy}
            onClick={(e) => {
              e.preventDefault()
              onSave(picked === 'draw' ? null : Number(picked))
            }}
          >
            Save
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
