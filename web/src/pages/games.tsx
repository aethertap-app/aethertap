import { useMutation, useQuery } from '@tanstack/react-query'
import { Crown, History as HistoryIcon, Inbox, Plus, Search, Swords, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { ArtImg } from '@/components/art-img'
import { YouBox, YourStats } from '@/components/game-figures'
import { Box, Notice, Page, PageHeader, Segmented, Tip } from '@/components/layout'
import { PlayingNow } from '@/components/live-games'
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
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, errorText, queryClient, useMe } from '@/lib/api'
import type { CardView } from '@/lib/decks'
import { isoDateTime } from '@/lib/dates'
import {
  GAMES,
  WAITING_GAMES,
  commanderText,
  formatLabel,
  loadUnsent,
  sendWaiting,
  useGames,
  useWaitingGames,
  type SavedGame,
} from '@/lib/game'
import { GAME_STATS } from '@/lib/game-stats'
import { clockText } from '@/lib/game-table'
import { nameColour, usePlayers } from '@/lib/players'
import { cn } from '@/lib/utils'

/** The two tabs of the Games page: Games holds the games going on and the games kept;
 * Statistics holds the signed-in user's own statistics. The chosen tab is in the address, so a
 * reload and the back button keep it. */
const GAME_TABS = [
  { value: 'games', label: 'Games' },
  { value: 'stats', label: 'Statistics' },
] as const
type GameTab = (typeof GAME_TABS)[number]['value']

/** Games: the tab switch, then a tab. Every game lives on the server; the device keeps only a working
 * copy of the one on screen. */
export function GamesPage() {
  const [params, setParams] = useSearchParams()
  const tab: GameTab = params.get('tab') === 'stats' ? 'stats' : 'games'
  return (
    <Page>
      <div className="mx-auto max-w-400">
        <PageHeader title="Games" icon={Swords}>
          {/* One group: the header would draw its divider on the phone's second line. */}
          <>
            <Segmented
              label="Games page"
              fill
              value={tab}
              options={GAME_TABS}
              onChange={(v) => setParams(v === 'games' ? {} : { tab: v })}
            />
            <Button asChild className="max-md:flex-1 pointer-coarse:min-h-11">
              {/* The mark says the entry before New game is this page on its Games tab (the address
                  is /games with no tab parameter), so a game started here leaves the table by
                  stepping back over it. */}
              <Link to="/games/new" state={params.has('tab') ? undefined : { fromGames: true }}>
                <Plus />
                New game
              </Link>
            </Button>
          </>
        </PageHeader>
        {tab === 'games' ? <GamesTab /> : <YourStats />}
      </div>
    </Page>
  )
}

/** The games going on and the games kept beside the user's own figures. On a phone and
 * a tablet the figures come first and the line about unsaved games has a bar of its own. */
function GamesTab() {
  const unsent = useUnsent()
  return (
    <div className="space-y-6 md:space-y-8">
      <PlayingNow />
      <WaitingGames />
      <div className="grid items-start gap-4 md:gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <YouBox className="xl:order-last" />
        <div className="min-w-0 space-y-4">
          <UnsentBar unsent={unsent} />
          <History unsent={unsent} />
        </div>
      </div>
    </div>
  )
}

/** The games another player saved, each waiting for the user to accept it, so it joins their history and
 * counts in their statistics, or to discard it, so it never does. Nothing at all while none waits. */
export function WaitingGames() {
  const games = useWaitingGames().data ?? []
  const me = useMe().data?.username
  const myId = usePlayers().data?.users.find((u) => u.username === me)?.id
  const [discarding, setDiscarding] = useState<SavedGame | null>(null)
  const answer = useMutation({
    mutationFn: (body: { games: number[]; accept: boolean }) =>
      api<void>('/api/games/answer', { method: 'POST', body }),
    onSuccess: () =>
      Promise.all([WAITING_GAMES, GAMES, GAME_STATS].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
    onError: (error) => toast.error(errorText(error)),
  })
  if (games.length === 0) return null
  const list: WaitingListProps = {
    games,
    myId,
    busy: answer.isPending,
    onAccept: (game) => answer.mutate({ games: [game.id], accept: true }),
    onDiscard: setDiscarding,
  }
  return (
    <Box
      title="Waiting for you"
      icon={Inbox}
      count={games.length}
      aside={
        games.length > 1 ? (
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:min-h-11"
            disabled={answer.isPending}
            onClick={() => answer.mutate({ games: games.map((g) => g.id), accept: true })}
          >
            Accept all
          </Button>
        ) : null
      }
    >
      {/* Five rows of 60 px under the 36 px heading. */}
      <ScrollArea className="@container max-md:hidden" viewportClassName="max-h-[21rem]">
        <WaitingTable {...list} />
      </ScrollArea>
      <ScrollArea className="md:hidden" viewportClassName="max-h-[30rem]">
        <WaitingList {...list} />
      </ScrollArea>
      <AlertDialog open={discarding !== null} onOpenChange={(open) => !open && setDiscarding(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this game?</AlertDialogTitle>
            <AlertDialogDescription>
              {discarding ? `${resultText(discarding)}, ${isoDateTime(discarding.ended_at)}. ` : ''}
              It will never count in your statistics, and you can&apos;t bring it back. It stays for everyone else who
              played.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => discarding && answer.mutate({ games: [discarding.id], accept: false })}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  )
}

interface WaitingListProps {
  games: SavedGame[]
  /** The signed-in user's id, to find their own seat. */
  myId: number | undefined
  busy: boolean
  onAccept: (game: SavedGame) => void
  onDiscard: (game: SavedGame) => void
}

/** What the user's own seat played: the deck's name and what led it, either of them missing. */
function played(game: SavedGame, myId: number | undefined) {
  const seat = game.seats.find((s) => s.user !== null && s.user === myId)
  return [seat?.deck_name, commanderText(seat?.commanders ?? [])].filter((word): word is string => Boolean(word))
}

function AnswerButtons({
  game,
  busy,
  onAccept,
  onDiscard,
}: Omit<WaitingListProps, 'games' | 'myId'> & { game: SavedGame }) {
  const which = `${resultText(game)}, ${isoDateTime(game.ended_at)}`
  return (
    <div className="flex justify-end gap-2 max-md:*:flex-1">
      <Button
        size="sm"
        variant="outline"
        className="text-bad hover:text-bad pointer-coarse:min-h-11"
        aria-label={`Discard: ${which}`}
        disabled={busy}
        onClick={() => onDiscard(game)}
      >
        Discard
      </Button>
      <Button
        size="sm"
        className="pointer-coarse:min-h-11"
        aria-label={`Accept: ${which}`}
        disabled={busy}
        onClick={() => onAccept(game)}
      >
        Accept
      </Button>
    </div>
  )
}

/** The waiting games from 768 px: one row a game. Where the box is narrow, what the user played folds
 * under the players. */
function WaitingTable({ games, myId, ...answer }: WaitingListProps) {
  const head = 'h-9 text-2xs tracking-wide text-ink-faint uppercase'
  const wide = 'hidden @3xl:table-cell'
  const small = 'block truncate text-2xs font-normal text-ink-faint'
  return (
    <table className="w-full text-sm">
      <TableHeader className="sticky top-0 z-[1] bg-surface shadow-[inset_0_-1px_0_var(--color-line)]">
        <TableRow className="border-0 hover:bg-transparent">
          <TableHead className={cn(head, 'pl-4')}>Result</TableHead>
          <TableHead className={cn(head, wide, 'w-2/5')}>You played</TableHead>
          <TableHead className={cn(head, 'w-full @3xl:w-3/5')}>Players</TableHead>
          <TableHead className={cn(head, 'pl-4')}>Ended</TableHead>
          <TableHead className={cn(head, 'pr-4 text-right')}>Accept or discard</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {games.map((game) => {
          const [first, second] = played(game, myId)
          return (
            <TableRow key={game.id} className="h-15">
              <TableCell className="max-w-44 py-0 pl-4 font-medium text-ink">
                <Result game={game} />
                {game.host ? <span className={small}>Saved by {game.host}</span> : null}
              </TableCell>
              <TableCell className={cn(wide, 'max-w-0 py-0 text-ink')}>
                <span className="block truncate">{first ?? 'No deck'}</span>
                <span className={small}>{second ?? formatLabel(game.format)}</span>
              </TableCell>
              <TableCell className="max-w-0 py-0">
                <Seats game={game} />
                <span className={cn(small, '@3xl:hidden')}>You played {first ?? 'no deck'}</span>
              </TableCell>
              <TableCell className="py-0 pl-4 text-ink-dim">
                {isoDateTime(game.ended_at)}
                <span className={small}>
                  {gameLength(game)} · {game.turns} {game.turns === 1 ? 'turn' : 'turns'}
                </span>
              </TableCell>
              <TableCell className="py-0 pr-4">
                <AnswerButtons game={game} {...answer} />
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </table>
  )
}

/** The waiting games on a phone: who won, who played and what the user played, the two answers below. */
function WaitingList({ games, myId, ...answer }: WaitingListProps) {
  return (
    <ul className="divide-y divide-line">
      {games.map((game) => (
        <li key={game.id} className="space-y-2.5 px-4 py-3 text-sm">
          <div className="space-y-0.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium text-ink">
                <Result game={game} />
              </span>
              <span className="shrink-0 text-2xs text-ink-faint">{isoDateTime(game.ended_at)}</span>
            </div>
            <Seats game={game} />
            <p className="truncate text-2xs text-ink-dim">You played {played(game, myId).join(' · ') || 'no deck'}</p>
            {game.host ? <p className="text-2xs text-ink-faint">Saved by {game.host}</p> : null}
          </div>
          <AnswerButtons game={game} {...answer} />
        </li>
      ))}
    </ul>
  )
}

/** What one pass over the waiting games found: how many still wait, and the refusals with a reason. */
interface UnsentResult {
  waiting: number
  refused: number
  message: string | null
}
interface Unsent extends UnsentResult {
  /** A pass goes on now. */
  saving: boolean
  save: () => void
}

/** The finished games that could not yet reach the server: tried once each time the page opens, and
 * at once by Save now. A game the server refuses is dropped, and the page says why. */
function useUnsent(): Unsent {
  const me = useMe()
  const userId = me.data?.id ?? null
  const [result, setResult] = useState<UnsentResult>(() => ({
    waiting: userId !== null ? loadUnsent(userId).length : 0,
    refused: 0,
    message: null,
  }))
  const [saving, setSaving] = useState(false)
  /** Sends every waiting game: one the server could not be reached for (or holds the session for)
   * waits and is tried again, one it refuses is dropped with its reason kept. Each game leaves the
   * list as the list stands when its send ends, so none finished meanwhile elsewhere is lost. It
   * changes no state itself, so the page can try it on opening. */
  const send = useCallback(async (): Promise<UnsentResult> => {
    if (userId === null) return { waiting: 0, refused: 0, message: null }
    const pass = await sendWaiting(userId, (game) => api('/api/games', { method: 'POST', body: game }))
    if (pass.sent > 0) for (const queryKey of [GAMES, GAME_STATS]) void queryClient.invalidateQueries({ queryKey })
    return { waiting: pass.waiting, refused: pass.refused, message: pass.message }
  }, [userId])
  // Try once each time the page opens, and only when a game is actually waiting.
  useEffect(() => {
    if (userId !== null && loadUnsent(userId).length > 0) void send().then(setResult)
  }, [send, userId])
  const save = () => {
    if (saving) return
    setSaving(true)
    void send()
      .then(setResult)
      .finally(() => setSaving(false))
  }
  return { ...result, saving, save }
}

const unsentText = (n: number) => `${n} ${n === 1 ? 'game' : 'games'} waiting to be saved on the server`

/** The line about unsaved games as a bar of its own, below 1280 px, and why a game was refused at any
 * width. */
export function UnsentBar({ unsent }: { unsent: Unsent }) {
  return (
    <>
      {unsent.waiting > 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface py-2 pr-2 pl-4 text-sm xl:hidden">
          <span className="min-w-0 grow text-ink-dim">{unsentText(unsent.waiting)}</span>
          <Button
            size="sm"
            variant="outline"
            className="pointer-coarse:min-h-11"
            disabled={unsent.saving}
            onClick={unsent.save}
          >
            Save now
          </Button>
        </div>
      ) : null}
      {unsent.refused > 0 ? (
        <Notice tone="bad">
          {unsent.refused} {unsent.refused === 1 ? 'game' : 'games'} could not be saved: {unsent.message}
        </Notice>
      ) : null}
    </>
  )
}

/** The games kept on the server, newest ended first: who won, who played, the format, the length, the
 * turns and when it ended. Past five games the list scrolls in its box, the column names staying on
 * top. */
export function History({ unsent }: { unsent?: Unsent }) {
  const games = useGames()
  const [deleting, setDeleting] = useState<SavedGame | null>(null)
  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/api/games/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      for (const queryKey of [GAMES, GAME_STATS]) void queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <Box
      title="History"
      icon={HistoryIcon}
      count={games.data?.length}
      aside={
        unsent && unsent.waiting > 0 ? (
          <span className="flex items-center gap-1.5 text-xs text-ink-faint max-xl:hidden">
            {unsentText(unsent.waiting)} ·
            <Button
              variant="link"
              size="xs"
              className="px-0 text-accent-hi"
              disabled={unsent.saving}
              onClick={unsent.save}
            >
              Save now
            </Button>
          </span>
        ) : null
      }
    >
      {games.isError ? (
        <div className="p-4">
          <Notice tone="bad">{errorText(games.error)}</Notice>
        </div>
      ) : !games.data ? (
        <Loading size="panel" label="Looking for your games" />
      ) : games.data.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">No games yet</p>
      ) : (
        <>
          {/* Five rows of 48 px under the 36 px heading. */}
          <ScrollArea className="@container max-md:hidden" viewportClassName="max-h-[17.375rem]">
            <HistoryTable games={games.data} onDelete={setDeleting} />
          </ScrollArea>
          <ScrollArea className="md:hidden" viewportClassName="max-h-[27.5rem]">
            <HistoryList games={games.data} onDelete={setDeleting} />
          </ScrollArea>
        </>
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this game?</AlertDialogTitle>
            <AlertDialogDescription>The game is gone for good.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && remove.mutate(deleting.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  )
}

interface GameListProps {
  games: SavedGame[]
  onDelete: (game: SavedGame) => void
}

const winnerOf = (game: SavedGame) =>
  game.winner !== null ? game.seats.find((s) => s.seat === game.winner) : undefined

/** How a game ended, in words. */
function resultText(game: SavedGame) {
  const winner = winnerOf(game)
  return winner ? `${winner.name} won` : 'Draw'
}

/** How a game ended: a crown and who won, or a draw. */
function Result({ game }: { game: SavedGame }) {
  const winner = winnerOf(game)
  if (!winner) return <span>Draw</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Crown className="size-3.5 shrink-0 text-accent" aria-hidden />
      <span className="truncate">{winner.name} won</span>
    </span>
  )
}

/** Who played, as colour dots and names on one line. What each led with and the time they took show on
 * hover or a tap. */
function Seats({ game }: { game: SavedGame }) {
  const names = game.seats.map((s) => s.name).join(', ')
  return (
    <Tip
      content={
        <ul className="space-y-0.5 text-left">
          {game.seats.map((seat) => (
            <li key={seat.seat}>
              {[seat.name, commanderText(seat.commanders), seat.time_ms > 0 ? clockText(0, seat.time_ms) : '']
                .filter(Boolean)
                .join(' · ')}
            </li>
          ))}
        </ul>
      }
    >
      <button
        type="button"
        className="relative flex max-w-full min-w-0 cursor-default items-center gap-2 text-left text-ink-dim after:absolute after:inset-x-0 after:-inset-y-3 after:content-['']"
      >
        <span aria-hidden className="flex shrink-0 -space-x-1">
          {game.seats.map((seat) => (
            <span
              key={seat.seat}
              className="size-3.5 rounded-full border-2 border-surface"
              style={{ backgroundColor: nameColour(seat.name) }}
            />
          ))}
        </span>
        <span className="truncate">{names}</span>
      </button>
    </Tip>
  )
}

function DeleteGame({ game, onDelete }: { game: SavedGame; onDelete: GameListProps['onDelete'] }) {
  if (!game.can_delete) return null
  return (
    <Button
      size="icon"
      variant="ghost"
      className="text-ink-faint hover:text-bad pointer-coarse:size-11"
      aria-label="Delete this game"
      onClick={() => onDelete(game)}
    >
      <Trash2 />
    </Button>
  )
}

const gameLength = (game: SavedGame) => clockText(game.started_at * 1000, game.ended_at * 1000)

/** History from 768 px: one row a game. Where the box is narrow, the format and the turns fold into the
 * small line under the result. */
function HistoryTable({ games, onDelete }: GameListProps) {
  const head = 'h-9 text-2xs tracking-wide text-ink-faint uppercase'
  const wide = 'hidden @3xl:table-cell'
  return (
    <table className="w-full text-sm">
      <TableHeader className="sticky top-0 z-[1] bg-surface shadow-[inset_0_-1px_0_var(--color-line)]">
        <TableRow className="border-0 hover:bg-transparent">
          <TableHead className={cn(head, 'pl-4')}>Result</TableHead>
          <TableHead className={cn(head, 'w-full')}>Players</TableHead>
          <TableHead className={cn(head, wide)}>Format</TableHead>
          <TableHead className={cn(head, 'text-right')}>Length</TableHead>
          <TableHead className={cn(head, wide, 'text-right')}>Turns</TableHead>
          <TableHead className={cn(head, 'pl-4')}>Ended</TableHead>
          <TableHead className={cn(head, 'pr-3')}>
            <span className="sr-only">Delete</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {games.map((game) => (
          <TableRow key={game.id} className="h-12">
            <TableCell className="max-w-44 py-0 pl-4 font-medium text-ink">
              <Result game={game} />
              <span className="block truncate text-2xs font-normal text-ink-faint @3xl:hidden">
                {formatLabel(game.format)} · {game.turns} {game.turns === 1 ? 'turn' : 'turns'}
              </span>
            </TableCell>
            <TableCell className="w-full max-w-0 py-0">
              <Seats game={game} />
            </TableCell>
            <TableCell className={cn(wide, 'py-0 text-ink-dim')}>{formatLabel(game.format)}</TableCell>
            <TableCell className="py-0 text-right text-ink-dim">{gameLength(game)}</TableCell>
            <TableCell className={cn(wide, 'py-0 text-right text-ink-dim')}>{game.turns}</TableCell>
            <TableCell className="py-0 pl-4 text-ink-faint">{isoDateTime(game.ended_at)}</TableCell>
            <TableCell className="py-0 pr-3 text-right">
              <DeleteGame game={game} onDelete={onDelete} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </table>
  )
}

/** History on a phone: three short lines a game, Delete on the right. */
function HistoryList({ games, onDelete }: GameListProps) {
  return (
    <ul className="divide-y divide-line">
      {games.map((game) => (
        <li key={game.id} className="flex min-h-22 items-center gap-2 py-2 pr-2 pl-4 text-sm">
          <div className="min-w-0 grow space-y-0.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium text-ink">
                <Result game={game} />
              </span>
              <span className="shrink-0 text-2xs text-ink-faint">{isoDateTime(game.ended_at)}</span>
            </div>
            <Seats game={game} />
            <p className="text-2xs text-ink-faint">
              {formatLabel(game.format)} · {gameLength(game)} · {game.turns} {game.turns === 1 ? 'turn' : 'turns'}
            </p>
          </div>
          <DeleteGame game={game} onDelete={onDelete} />
        </li>
      ))}
    </ul>
  )
}

/** A Scryfall search for cards that can lead; the pick goes to the seat, for this game only. */
export function CommanderSearch({
  current,
  onPick,
  onRemove,
}: {
  /** The commander the seat leads with now, or nothing. */
  current: string
  onPick: (card: CardView) => void
  onRemove: () => void
}) {
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  const found = useQuery({
    queryKey: ['commander-search', query],
    enabled: Boolean(query),
    queryFn: () => api<{ cards: CardView[] }>(`/api/cards/search?${new URLSearchParams({ q: query })}`),
  })
  const cards = (found.data?.cards ?? []).slice(0, 36)
  return (
    <div className="space-y-3">
      {current ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="text-ink-dim">
            Now: <span className="font-medium text-ink">{current}</span>
          </span>
          <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onRemove}>
            <Trash2 />
            Remove commander
          </Button>
        </div>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setQuery(['is:commander', typed.trim()].filter(Boolean).join(' '))
        }}
      >
        <Input
          aria-label="Search commanders"
          className="h-auto min-w-0"
          placeholder="Search commanders"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!typed.trim()}>
          <Search />
          Search
        </Button>
      </form>
      {!query ? null : found.isError ? (
        <Notice tone="bad">{errorText(found.error)}</Notice>
      ) : !found.data ? (
        <Loading size="panel" label="Searching cards" />
      ) : !cards.length ? (
        <p className="text-sm text-ink-faint">No cards found</p>
      ) : (
        <div className="grid grid-cols-3 gap-3 max-md:grid-cols-2! sm:grid-cols-4">
          {cards.map((c) => (
            <button key={c.id} type="button" onClick={() => onPick(c)} className="group min-w-0 text-left">
              <ArtImg
                src={c.image}
                className="aspect-[63/88] w-full rounded-[4.75%/3.5%] border border-line-strong bg-raised object-cover"
              />
              <span className="mt-1 block truncate text-xs text-ink group-hover:underline">{c.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
