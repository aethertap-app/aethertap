import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ChartColumn,
  ClipboardPaste,
  Coins,
  Ellipsis,
  Layers,
  ListPlus,
  MoveRight,
  Pencil,
  Plus,
  Printer,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  X,
  Image as ImageIcon,
} from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { ArtImg } from '@/components/art-img'
import { DeckArtPanel } from '@/components/deck-art'
import { Choice } from '@/components/choice'
import { Loading, Roll, Spinner } from '@/components/aethertap'
import { dealFrom } from '@/lib/deal'

import { ShareDeck } from '@/components/deck-image'
import { DeckTags, TagsButton } from '@/components/deck-tags'
import { CardDialog } from '@/components/card-dialog'
import { CardLink } from '@/components/card-preview'
import { CardTile } from '@/components/card-tile'
import { CardTable } from '@/components/card-table'
import { Quantity as QuantityControl } from '@/components/quantity'
import { CardPicture } from '@/components/flip-card'
import { ManaText } from '@/components/mana'
import {
  Check,
  Clip,
  Notice,
  Page,
  PageHeader,
  PanelBody,
  Section,
  Sections,
  Segmented,
  Tip,
} from '@/components/layout'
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useAddressWindow } from '@/lib/address-window'
import { api, errorText, queryClient, useMe } from '@/lib/api'
import { useOpenCard } from '@/lib/open-card'
import { setCardDragImage } from '@/lib/drag-image'
import { PRINTS, usePrints, type Print } from '@/lib/prints'
import { commanderProblems, standardProblems } from '@/lib/commander'
import { controlClass } from '@/lib/control'
import { useSaveSettings, useSettings } from '@/lib/settings'
import { COLORS, deckStats, RARITIES, typeSections } from '@/lib/deck-stats'
import { useDeckRecord } from '@/lib/game-stats'
import { findCardByName } from '@/lib/find-card-by-name'
import { countCards } from '@/lib/decklist'
import {
  BOARDS,
  DECKS,
  deckKey,
  applyToCards,
  addTokens,
  useDeck,
  leadArt,
  useDeckChange,
  useOtherDecks,
  type Board,
  type CardView,
  type Deck,
  type DeckCard,
} from '@/lib/decks'
import { ArtPicker } from '@/components/art-dialog'
import { ComparePanel } from '@/components/compare-panel'
import { CombosPanel } from '@/components/combos-panel'
import { NeededTokens } from '@/components/needed-tokens'
import { MakePrint, RenameDeck } from '@/components/deck-windows'

const GROUPS = [
  { value: 'boards', label: 'Boards' },
  { value: 'types', label: 'Types' },
] as const
const VIEWS = [
  { value: 'table', label: 'Table' },
  { value: 'art', label: 'Art' },
] as const
type View = (typeof VIEWS)[number]['value']

/** The dataTransfer type carrying the deck card ids a drag wants moved. */
const CARD_DRAG = 'application/x-aethertap-cards'

/** Whether a drag carries cards this page can move. */
const carriesCards = (e: React.DragEvent) => e.dataTransfer.types.includes(CARD_DRAG)

/** A card drag, started on a tile or a table row, dropped on a board's section. */
type CardDrag = {
  /** True while a drag is under way: empty boards show as drop zones then. */
  active: boolean
  start: (e: React.DragEvent, card: DeckCard, from?: 'tile' | 'row') => void
  drop: (e: React.DragEvent, board: Board) => void
}

export function DeckPage() {
  const id = Number(useParams().id)
  const deck = useDeck(id)
  if (deck.isError)
    return (
      <Page>
        <Notice tone="bad">{errorText(deck.error)}</Notice>
      </Page>
    )
  if (!deck.data)
    return (
      <Page>
        <Loading label="Opening the deck" />
      </Page>
    )
  return deck.data.mine ? <DeckView deck={deck.data} /> : <OtherDeckView deck={deck.data} />
}

/** Another user's deck, only to read: the commander's art as a band across
 * the top, then the cards. */
function OtherDeckView({ deck }: { deck: Deck }) {
  const controls = useControls()
  const { open } = useOpenCard()
  // The owner's username; the author can be someone else, the person a share code came from.
  const owner = useOtherDecks().data?.find((d) => d.id === deck.id)?.username ?? deck.author
  const stats = useMemo(() => deckStats(deck.cards), [deck.cards])
  const commanders = deck.cards.filter((c) => c.board === 'commander')
  const art = deck.cover ?? leadArt(deck.cards)
  const groups: { title: string; cards: DeckCard[] }[] =
    controls.group === 'types'
      ? typeSections(deck.cards).map(({ title, cards }) => ({ title, cards }))
      : BOARDS.map((b) => ({ title: b.label, cards: deck.cards.filter((c) => c.board === b.key) }))
  return (
    <Page>
      <header className="relative mb-4 flex h-52 flex-col justify-end overflow-hidden rounded-lg border border-line bg-surface p-5 max-md:-mx-4 max-md:-mt-[max(0.75rem,var(--edge-top))] max-md:h-[calc(10rem+var(--edge-top))] max-md:rounded-none max-md:border-x-0 max-md:border-t-0 max-md:p-4 sm:max-md:-mx-6">
        {/* The art is too small for a whole wide band: soft across all of it, sharp at the right. */}
        <ArtImg
          src={art}
          window="page"
          className="absolute inset-0 size-full scale-110 object-cover object-[50%_30%] blur-xl max-md:hidden"
        />
        <ArtImg
          src={art}
          window="page"
          className="absolute inset-y-0 right-0 h-full w-full max-w-3xl object-cover object-[50%_25%] md:[mask-image:linear-gradient(to_right,transparent,black_45%)]"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/45 to-black/20" />
        <p className="relative text-sm text-white/80">{owner}&apos;s deck</p>
        <h1 className="relative text-2xl font-semibold tracking-tight text-white">
          <Clip>{deck.name}</Clip>
        </h1>
        <p className="relative mt-1 text-sm text-white/80">
          {[
            commanders.map((c) => c.card.name).join(' and '),
            FORMATS.find((f) => f.value === deck.format)?.label,
            plural(stats.played, 'card'),
            stats.price ? `$${stats.price.toFixed(0)}` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>
      <div className="mb-4 flex flex-wrap justify-end gap-2 max-md:justify-start">
        <Segmented label="Group" value={controls.group} options={GROUPS} onChange={controls.setGroup} />
        <Segmented label="View" value={controls.view} options={VIEWS} onChange={controls.setView} />
      </div>
      {/* As on the owner's own deck: the figures at the right, under the cards below 1280 px. */}
      <div className="grid items-start gap-6 max-xl:grid-cols-1! lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Sections>
          {deck.cards.length === 0 ? <Notice>No cards yet</Notice> : null}
          {groups
            .filter((g) => g.cards.length > 0)
            .map((g) => (
              <Section key={g.title} title={g.title} icon={Layers} count={g.cards.reduce((n, c) => n + c.quantity, 0)}>
                {controls.view === 'table' ? (
                  <CardTable
                    onOpen={(card) => open(card.id)}
                    rows={g.cards.map((c) => ({
                      key: c.id,
                      card: c.card,
                      quantity: {
                        value: c.quantity,
                        cell: <span className="font-medium text-highlight">{c.quantity}</span>,
                      },
                    }))}
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-3 p-4 max-md:grid-cols-2! sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                    {g.cards.map((c) => (
                      <CardTile key={c.id} card={c.card}>
                        <span className="text-xs font-medium text-highlight">{c.quantity}</span>
                      </CardTile>
                    ))}
                  </div>
                )}
              </Section>
            ))}
        </Sections>
        <div className="space-y-6">
          {deck.cards.length ? (
            <StatsPanel stats={stats} cards={deck.cards.map((c) => c.card)} deckId={deck.id} mine={false} />
          ) : null}
          <NeededTokens deckId={deck.id} />
        </div>
      </div>
      <CardDialog cards={deck.cards.map((c) => c.card)} />
    </Page>
  )
}

function useControls() {
  const [params, setParams] = useSearchParams()
  // Boards is the deck's own grouping; it leaves nothing in the address, Types asks for itself.
  const group = params.get('group') === 'types' ? 'types' : 'boards'
  const view: View = VIEWS.find((v) => v.value === params.get('view'))?.value ?? 'table'
  const set = (key: string, value: string, fallback: string) =>
    setParams(
      (p) => {
        if (value === fallback) p.delete(key)
        else p.set(key, value)
        return p
      },
      { replace: true },
    )
  return {
    group,
    view,
    setGroup: (g: string) => set('group', g, 'boards'),
    setView: (v: string) => set('view', v, 'table'),
  } as const
}

/** The cards ticked for an action on several at once. */
type Selection = { ids: Set<number>; toggle: (id: number) => void }

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

function DeckView({ deck }: { deck: Deck }) {
  const controls = useControls()
  const navigate = useNavigate()
  const stats = useMemo(() => deckStats(deck.cards), [deck.cards])
  const [ids, setIds] = useState<Set<number>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [printName, setPrintName] = useState('')
  const [busy, setBusy] = useState<null | 'move' | 'delete'>(null)
  const [dragging, setDragging] = useState(false)
  const chosen = deck.cards.filter((c) => ids.has(c.id))
  // Both groupings show every card of the deck, so "All" ticks the whole deck.
  const allOn = deck.cards.length > 0 && deck.cards.every((c) => ids.has(c.id))
  const selection: Selection = {
    ids,
    toggle: (id) =>
      setIds((s) => {
        const next = new Set(s)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
  }
  const clear = () => setIds(new Set())
  /** One action on the given cards, then `after`; the bar and a card drop share its busy, toasts and wording. */
  const moveCards = async (cards: DeckCard[], change: { board: Board } | { remove: true }, after: () => void) => {
    if (busy) return
    const moved = 'board' in change
    setBusy(moved ? 'move' : 'delete')
    try {
      const label = moved ? BOARDS.find((b) => b.key === change.board)?.label : undefined
      const { done, failed } = await applyToCards(deck, cards, change)
      const verb = moved ? 'Moved' : 'Deleted'
      if (failed.length) toast.error(`Not ${verb.toLowerCase()}: ${failed.join(', ')}`)
      // Nothing to report when every card was already where it was asked.
      else if (done.length) toast.success(`${verb} ${plural(done.length, 'card')}${label ? ` to ${label}` : ''}`)
      after()
    } finally {
      setBusy(null)
    }
  }
  /** A drag onto a board's section: move what it carries, then drop those cards' ticks. */
  const drag: CardDrag = {
    active: dragging,
    start: (e, card, from) => {
      const carried = ids.has(card.id) ? [...ids] : [card.id]
      e.dataTransfer.setData(CARD_DRAG, JSON.stringify(carried))
      e.dataTransfer.effectAllowed = 'move'
      const src = card.card.image ?? undefined
      if (from === 'tile') {
        // Grid tile: a picture as wide as the tile, grabbed where the pointer is.
        const rect = e.currentTarget.getBoundingClientRect()
        setCardDragImage(e, src, rect.width, { x: e.clientX - rect.left, y: e.clientY - rect.top })
      } else {
        // Table row: a fixed-width picture centred on the pointer.
        setCardDragImage(e, src, 120)
      }
      setDragging(true)
      // A dragged row gives back no drag end, so clear the flag where every drag ends, on the document.
      document.addEventListener('dragend', () => setDragging(false), { once: true })
    },
    drop: (e, board) => {
      setDragging(false)
      let carried: number[]
      try {
        carried = JSON.parse(e.dataTransfer.getData(CARD_DRAG)) as number[]
      } catch {
        return
      }
      const cards = deck.cards.filter((c) => carried.includes(c.id))
      if (cards.length === 0) return
      void moveCards(cards, { board }, () =>
        setIds((s) => {
          const next = new Set(s)
          for (const id of carried) next.delete(id)
          return next
        }),
      )
    },
  }
  const apply = (change: { board: Board } | { remove: true }) => moveCards(chosen, change, clear)
  /** A print of just the ticked cards, named; opens it once made, like the panel's print. */
  const makePrint = useMutation({
    mutationFn: () =>
      api<Print>('/api/prints', {
        method: 'POST',
        body: { deck_id: deck.id, cards: chosen.map((c) => c.id), name: printName.trim() },
      }),
    onSuccess: (print) => {
      void queryClient.invalidateQueries({ queryKey: PRINTS })
      clear()
      setPrinting(false)
      navigate(`/prints/${print.id}`)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <Page>
      <PageHeader
        title={deck.name}
        icon={Layers}
        parent={{ label: 'Decks', to: '/decks' }}
        brief={[FORMATS.find((f) => f.value === deck.format)?.label, plural(stats.played, 'card')]
          .filter(Boolean)
          .join(', ')}
        under={<DeckTags deck={deck} />}
      >
        <Segmented label="Group" value={controls.group} options={GROUPS} onChange={controls.setGroup} />
        <Segmented label="View" value={controls.view} options={VIEWS} onChange={controls.setView} />
      </PageHeader>
      {/* Below 1280 px the side column stacks under the cards in one column. The ! is needed
          because Tailwind sorts lg: after max-xl:, so lg: would still win from 1024 to 1279 px. */}
      <div
        className={`grid items-start gap-6 max-xl:grid-cols-1! lg:grid-cols-[minmax(0,1fr)_18rem] ${ids.size > 0 ? 'pb-24 max-md:pb-48' : ''}`}
      >
        <Sections>
          <AddCards deck={deck} />
          {deck.misses.length ? <Misses deck={deck} /> : null}
          {deck.cards.length === 0 ? (
            <Notice>Paste a list to start</Notice>
          ) : controls.group === 'types' ? (
            <ByType deck={deck} view={controls.view} selection={selection} drag={drag} />
          ) : (
            <ByBoard deck={deck} view={controls.view} selection={selection} drag={drag} />
          )}
        </Sections>
        <div className="space-y-6">
          <FormatPanel deck={deck} />
          {deck.cards.length ? <DeckArtPanel deck={deck} /> : null}
          <DeckPrints deck={deck} />
          <ControlsPanel deck={deck} />
          <StatsPanel stats={stats} cards={deck.cards.map((c) => c.card)} deckId={deck.id} />
          <NeededTokens deckId={deck.id} />
        </div>
      </div>
      {ids.size > 0 ? (
        <div className="tick-bar fixed bottom-[calc(1.5rem+var(--edge-bottom))] left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 shadow-overlay max-md:inset-x-0 max-md:bottom-0 max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:px-3 max-md:pt-2 max-md:pb-[calc(0.5rem+var(--edge-bottom))]">
          <span className="text-xs text-ink-dim">
            <Roll value={ids.size} /> {ids.size === 1 ? 'card' : 'cards'} selected
          </span>
          <button
            type="button"
            className={controlClass()}
            disabled={busy !== null}
            onClick={() => setIds(allOn ? new Set() : new Set(deck.cards.map((c) => c.id)))}
          >
            {allOn ? 'None' : 'All'}
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={controlClass()} disabled={ids.size === 0 || busy !== null}>
                {busy === 'move' ? <Spinner className="size-3.5" /> : <MoveRight className="size-3.5" />}
                Move to
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-2xs text-ink-faint uppercase">Move to</DropdownMenuLabel>
              {BOARDS.map((b) => (
                <DropdownMenuItem key={b.key} onSelect={() => apply({ board: b.key })}>
                  {b.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            className={controlClass()}
            disabled={ids.size === 0 || busy !== null}
            onClick={() => setConfirming(true)}
          >
            {busy === 'delete' ? <Spinner className="size-3.5" /> : <Trash2 className="size-3.5" />}
            Delete
          </button>
          <button
            type="button"
            className={controlClass()}
            disabled={busy !== null}
            onClick={() => {
              setPrintName(`${deck.name} (partial)`)
              setPrinting(true)
            }}
          >
            <Printer className="size-3.5" />
            Print selected
          </button>
          <button type="button" className={controlClass()} aria-label="Clear the selection" onClick={clear}>
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}
      <CardDialog cards={deck.cards.map((c) => c.card)} />
      <DeckPrinting deck={deck} />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {plural(chosen.length, 'card')}?</AlertDialogTitle>
            <AlertDialogDescription>They leave the deck. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => apply({ remove: true })}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={printing} onOpenChange={setPrinting}>
        <AlertDialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (printName.trim() && !makePrint.isPending) makePrint.mutate()
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Print {plural(chosen.length, 'card')}</AlertDialogTitle>
            </AlertDialogHeader>
            <Input
              className="my-4"
              aria-label="Print name"
              maxLength={120}
              value={printName}
              onChange={(e) => setPrintName(e.target.value)}
            />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button
                type="submit"
                disabled={!printName.trim()}
                busy={makePrint.isPending}
                busyLabel="Making the print"
              >
                <Printer />
                Make the print
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  )
}

const ADD_WAYS = [
  { value: 'search', label: 'Search' },
  { value: 'paste', label: 'Paste a list' },
] as const

/** Cards come in by a search, one at a time, or by a pasted list. */
function AddCards({ deck }: { deck: Deck }) {
  const [way, setWay] = useState<'search' | 'paste'>('search')
  return (
    <Section title="Add cards" icon={ListPlus}>
      <PanelBody className="space-y-3">
        <Segmented label="Add by" value={way} options={ADD_WAYS} onChange={setWay} />
        {way === 'search' ? <SearchToAdd deck={deck} /> : <PasteToAdd deck={deck} />}
      </PanelBody>
    </Section>
  )
}

/** A Scryfall search, most played first, each card added to the main deck with a click. */
function SearchToAdd({ deck }: { deck: Deck }) {
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  const found = useQuery({
    queryKey: ['search', `${query} order:edhrec`],
    enabled: Boolean(query),
    queryFn: () =>
      api<{ cards: CardView[] }>(`/api/cards/search?${new URLSearchParams({ q: query, order: 'edhrec' })}`),
  })
  const add = useDeckChange(deck.id, (card: CardView) =>
    api<Deck>(`/api/decks/${deck.id}/import`, {
      method: 'POST',
      body: { text: `1 ${card.name} (${card.set}) ${card.collector_number}` },
    }),
  )
  const inDeck = new Map<string, number>()
  for (const c of deck.cards)
    if (c.board === 'main' || c.board === 'commander')
      inDeck.set(c.card.name, (inDeck.get(c.card.name) ?? 0) + c.quantity)
  const ids = new Set(deck.cards.map((c) => c.card.id))
  const cards = (found.data?.cards ?? []).slice(0, 36)
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setQuery(typed.trim())
        }}
      >
        <Input
          aria-label="Search cards"
          placeholder="Search cards: Sol Ring, o:haste, t:equipment"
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
        <div className="grid grid-cols-3 gap-3 max-md:grid-cols-2! sm:grid-cols-4 xl:grid-cols-6">
          {cards.map((c, i) => (
            <div
              key={c.id}
              ref={dealFrom}
              className="deal min-w-0"
              style={{ '--i': Math.min(i, 12) } as React.CSSProperties}
            >
              <CardTile card={c}>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-2xs"
                  disabled={add.isPending}
                  busy={add.isPending && add.variables.id === c.id}
                  failed={add.isError}
                  doneLabel="Added"
                  onClick={() => add.mutate(c)}
                >
                  <Plus className="size-3" />
                  Add
                </Button>
                {inDeck.get(c.name) ? (
                  <span className="text-2xs text-highlight">{inDeck.get(c.name)} in deck</span>
                ) : null}
              </CardTile>
            </div>
          ))}
        </div>
      )}
      {/* Found cards open their own preview; one already in the deck opens the deck's. */}
      <CardDialog cards={cards.filter((c) => !ids.has(c.id))} />
    </div>
  )
}

/** A pasted deck list, any format, sections deciding the boards. */
function PasteToAdd({ deck }: { deck: Deck }) {
  const [text, setText] = useState('')
  const add = useDeckChange(deck.id, (list: string) =>
    api<Deck>(`/api/decks/${deck.id}/import`, { method: 'POST', body: { text: list } }),
  )
  const settings = useSettings()
  const save = useSaveSettings()
  const me = useMe()
  const count = countCards(text)
  const tokenSwitch = (
    <label className="flex items-center gap-2 text-xs text-ink-dim">
      <Switch
        checked={settings.data?.values.auto_tokens ?? true}
        onCheckedChange={(on) => save.mutate({ auto_tokens: on })}
      />
      Add the tokens these cards make
    </label>
  )
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        add.mutate(text, {
          onSuccess: (d) => {
            setText('')
            const missed = d.misses.length - deck.misses.length
            if (missed > 0) toast.success(`Added, ${missed} not matched`)
          },
        })
      }}
    >
      <Textarea
        aria-label="Deck list"
        className="[field-sizing:fixed] min-h-28 font-mono text-xs"
        placeholder={
          'Commander\n1 Krenko, Mob Boss\n\nDeck\n1x Sol Ring (C19) 221\n4 Lightning Bolt lang:ja\n1 t:Treasure'
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-4">
        <Button
          type="submit"
          size="sm"
          disabled={!count}
          busy={add.isPending}
          failed={add.isError}
          busyLabel="Adding"
          doneLabel="Added"
        >
          <ClipboardPaste />
          {count ? `Add ${count} ${count === 1 ? 'card' : 'cards'}` : 'Add'}
        </Button>
        {/* The switch writes the shared auto-tokens setting, the admin's to change: the rest do not see it. */}
        {me.data?.is_admin ? tokenSwitch : null}
      </div>
    </form>
  )
}

function Misses({ deck }: { deck: Deck }) {
  const dismiss = useDeckChange(
    deck.id,
    (missId: number) => api<Deck>(`/api/decks/${deck.id}/misses/${missId}`, { method: 'DELETE' }),
    (d, missId) => ({ ...d, misses: d.misses.filter((m) => m.id !== missId) }),
  )
  return (
    <Section title="Not matched" icon={TriangleAlert} count={deck.misses.length}>
      <ul className="divide-y divide-line">
        {deck.misses.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-4 py-2">
            <span className="min-w-0 grow font-mono text-xs text-ink">
              <Clip>
                <ManaText text={m.line} />
              </Clip>
            </span>
            <span className="min-w-0 shrink text-xs text-bad">
              <Clip>
                <ManaText text={m.reason} />
              </Clip>
            </span>
            <Tip content="Dismiss">
              <button type="button" className={controlClass()} onClick={() => dismiss.mutate(m.id)}>
                <X className="size-3.5" />
              </button>
            </Tip>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** A board's section as a drop target: it takes only a card drag and rings with the accent while one is over it. */
function BoardDrop({ board, drag, children }: { board: Board; drag: CardDrag; children: React.ReactNode }) {
  const [over, setOver] = useState(false)
  return (
    <div
      className="board-glow"
      data-over={over || undefined}
      onDragOver={(e) => {
        if (!carriesCards(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        if (!carriesCards(e)) return
        e.preventDefault()
        drag.drop(e, board)
      }}
    >
      {children}
    </div>
  )
}

/** A deck's section as both groupings draw it: a drop target that rings while a card is dragged
 * over it, holding the cards of its board, or "Drop cards here" while the board is empty; an empty
 * section hides when nothing is dragged. */
function BoardSection({
  deck,
  board,
  title,
  cards,
  view,
  selection,
  drag,
}: {
  deck: Deck
  board: Board
  title: string
  cards: DeckCard[]
  view: View
  selection: Selection
  drag: CardDrag
}) {
  // An empty section hides, except while a card is on its way to it.
  if (cards.length === 0 && !drag.active) return null
  const count = cards.reduce((n, c) => n + c.quantity, 0)
  return (
    <BoardDrop board={board} drag={drag}>
      <Section title={title} icon={Layers} count={count}>
        {cards.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-ink-faint">Drop cards here</p>
        ) : (
          <Cards deck={deck} cards={cards} view={view} selection={selection} drag={drag} />
        )}
      </Section>
    </BoardDrop>
  )
}

function ByBoard({ deck, view, selection, drag }: { deck: Deck; view: View; selection: Selection; drag: CardDrag }) {
  return (
    <>
      {BOARDS.map((b) => (
        <BoardSection
          key={b.key}
          deck={deck}
          board={b.key}
          title={b.label}
          cards={deck.cards.filter((c) => c.board === b.key)}
          view={view}
          selection={selection}
          drag={drag}
        />
      ))}
    </>
  )
}

function ByType({ deck, view, selection, drag }: { deck: Deck; view: View; selection: Selection; drag: CardDrag }) {
  return (
    <>
      {typeSections(deck.cards).map((s) =>
        // A type section with no cards hides; the board's own sections show as a drop zone while a
        // card is dragged.
        s.board === 'main' && s.cards.length === 0 ? null : (
          <BoardSection
            key={s.title}
            deck={deck}
            board={s.board}
            title={s.title}
            cards={s.cards}
            view={view}
            selection={selection}
            drag={drag}
          />
        ),
      )}
    </>
  )
}

function useCardChanges(deck: Deck) {
  const id = deck.id
  const setQuantity = useDeckChange(
    id,
    ({ card, quantity }: { card: number; quantity: number }) =>
      api<Deck>(`/api/decks/${id}/cards/${card}`, { method: 'PATCH', body: { quantity } }),
    (d, { card, quantity }) => ({ ...d, cards: d.cards.map((c) => (c.id === card ? { ...c, quantity } : c)) }),
  )
  const move = useDeckChange(
    id,
    ({ card, board }: { card: number; board: Board }) =>
      api<Deck>(`/api/decks/${id}/cards/${card}`, { method: 'PATCH', body: { board } }),
    (d, { card, board }) => ({ ...d, cards: d.cards.map((c) => (c.id === card ? { ...c, board } : c)) }),
  )
  const remove = useDeckChange(
    id,
    (card: number) => api<Deck>(`/api/decks/${id}/cards/${card}`, { method: 'DELETE' }),
    (d, card) => ({ ...d, cards: d.cards.filter((c) => c.id !== card) }),
  )
  return { setQuantity, move, remove }
}

function Cards({
  deck,
  cards,
  view,
  selection,
  drag,
}: {
  deck: Deck
  cards: DeckCard[]
  view: View
  selection: Selection
  drag: CardDrag
}) {
  const changes = useCardChanges(deck)
  const { open } = useOpenCard()
  if (view === 'table') {
    return (
      <CardTable
        onOpen={(card) => open(card.id)}
        rows={cards.map((c) => ({
          key: c.id,
          card: c.card,
          quantity: { value: c.quantity, cell: <Quantity card={c} changes={changes} /> },
          actions: <CardMenu card={c} changes={changes} />,
          select: { on: selection.ids.has(c.id), toggle: () => selection.toggle(c.id) },
          drag: (e: React.DragEvent) => drag.start(e, c, 'row'),
        }))}
      />
    )
  }
  return (
    // Two columns on a phone; the ! beats the sm: step, which Tailwind sorts after max-md:.
    <div className="grid grid-cols-2 gap-3 p-4 max-md:grid-cols-2! sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
      {cards.map((c, i) => {
        const shown = c.card
        const on = selection.ids.has(c.id)
        return (
          <div
            key={c.id}
            ref={dealFrom}
            className="deal min-w-0"
            style={{ '--i': Math.min(i, 12) } as React.CSSProperties}
          >
            <div className="relative" draggable onDragStart={(e) => drag.start(e, c, 'tile')}>
              <CardPicture
                front={shown.image}
                back={shown.back_image}
                alt={c.card.name}
                imgClassName={`w-full rounded-[4.75%/3.5%] border ${
                  on ? 'border-accent ring-2 ring-accent' : 'border-line-strong'
                }`}
                onOpen={() => open(c.card.id)}
                buttonProps={{ className: 'block w-full cursor-pointer' }}
              />
              {/* The tick box sits beside the opening button, never inside it:
                  a button inside a button is invalid HTML. */}
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`Select ${c.card.name}`}
                className="absolute top-2 left-2 cursor-pointer rounded bg-surface/90 p-0.5"
                onClick={() => selection.toggle(c.id)}
              >
                <Check on={on} />
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-1.5 text-xs">
              <span className="font-medium text-highlight">{c.quantity}</span>
              <span className="min-w-0 grow text-ink-dim">
                <Clip>{c.card.name}</Clip>
              </span>
              <CardMenu card={c} changes={changes} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

type Changes = ReturnType<typeof useCardChanges>

function Quantity({ card, changes }: { card: DeckCard; changes: Changes }) {
  const step = (by: number) => {
    const quantity = card.quantity + by
    if (quantity >= 1 && quantity <= 999) changes.setQuantity.mutate({ card: card.id, quantity })
  }
  return <QuantityControl card={card} onStep={step} />
}

function CardMenu({ card, changes }: { card: DeckCard; changes: Changes }) {
  const win = useAddressWindow('art')
  const choosePrinting = (id: number) => win.open(String(id))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${card.card.name}`} className={controlClass()}>
          <Ellipsis className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => choosePrinting(card.id)}>
          <ImageIcon />
          Choose printing
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-2xs text-ink-faint uppercase">Move to</DropdownMenuLabel>
        {BOARDS.filter((b) => b.key !== card.board).map((b) => (
          <DropdownMenuItem key={b.key} onSelect={() => changes.move.mutate({ card: card.id, board: b.key })}>
            {b.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => changes.remove.mutate(card.id)}>
          <Trash2 />
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Every button that acts on the whole deck, in one panel under the prints. */
function ControlsPanel({ deck }: { deck: Deck }) {
  return (
    <Section title="Controls" icon={SlidersHorizontal}>
      <PanelBody className="grid gap-2">
        <ShareDeck deck={deck} />
        <CombosPanel deck={deck} />
        <ComparePanel deck={deck} />
        <TagsButton deck={deck} />
        <DeckControls deck={deck} />
      </PanelBody>
    </Section>
  )
}
/** Rename, add tokens and delete deck: the three buttons and the two dialogs they open. */
function DeckControls({ deck }: { deck: Deck }) {
  const navigate = useNavigate()
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const tokens = useDeckChange(deck.id, () => addTokens(deck.id))
  const add = () => {
    const before = deck.cards.filter((c) => c.board === 'tokens').length
    tokens.mutate(undefined, {
      onSuccess: (d) => {
        const added = d.cards.filter((c) => c.board === 'tokens').length - before
        toast.success(added ? `${added} ${added === 1 ? 'token' : 'tokens'} added` : 'No tokens to add')
      },
    })
  }
  const remove = useMutation({
    mutationFn: () => api<{ removed: boolean }>(`/api/decks/${deck.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: deckKey(deck.id) })
      void queryClient.invalidateQueries({ queryKey: DECKS })
      navigate('/decks')
      toast.success(`Deleted ${deck.name}`)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <>
      <Button className="w-full" variant="outline" onClick={() => setRenaming(true)}>
        <Pencil />
        Rename
      </Button>
      <Button className="w-full" variant="outline" disabled={tokens.isPending} onClick={add}>
        <Coins />
        Add tokens
      </Button>
      <Button className="w-full" variant="destructive" onClick={() => setDeleting(true)}>
        <Trash2 />
        Delete deck
      </Button>
      <RenameDeck deck={deck} open={renaming} onOpenChange={setRenaming} />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deck.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its cards, lines and prints go with it. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

const FORMATS = [
  { value: 'none', label: 'None' },
  { value: 'commander', label: 'Commander' },
  { value: 'standard', label: 'Standard' },
] as const

/** Commander and Standard are the formats checked; a deck with none set is not checked at all. */
function FormatPanel({ deck }: { deck: Deck }) {
  const setFormat = useDeckChange(
    deck.id,
    (format: string) => api<Deck>(`/api/decks/${deck.id}`, { method: 'PATCH', body: { format } }),
    (d, format) => ({ ...d, format: format || null }),
  )
  const format: (typeof FORMATS)[number]['value'] =
    deck.format === 'commander' || deck.format === 'standard' ? deck.format : 'none'
  const problems = useMemo(() => {
    if (format === 'commander') return commanderProblems(deck.cards)
    if (format === 'standard') return standardProblems(deck.cards)
    return []
  }, [format, deck.cards])
  return (
    <Section
      title="Format"
      icon={ShieldCheck}
      action={
        <Choice
          label="Format"
          value={format}
          options={FORMATS}
          onChange={(v) => setFormat.mutate(v === 'none' ? '' : v)}
          className="max-md:min-h-11"
        />
      }
    >
      {format === 'none' ? null : (
        <PanelBody>
          {problems.length === 0 ? (
            <p className="text-xs text-good">Follows the {format === 'standard' ? 'Standard' : 'Commander'} rules</p>
          ) : (
            <ul className="space-y-1 text-xs text-bad">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </PanelBody>
      )}
    </Section>
  )
}

function StatsPanel({
  stats,
  cards,
  deckId,
  mine = true,
}: {
  stats: ReturnType<typeof deckStats>
  cards: CardView[]
  deckId: number
  mine?: boolean
}) {
  const peak = Math.max(1, ...stats.curve)
  // The deck's record in its games, for the owner alone; the line shows only once it has been
  // played.
  const record = useDeckRecord(deckId, mine)
  return (
    <Section title="Statistics" icon={ChartColumn} count={stats.played}>
      <PanelBody className="space-y-5">
        {mine && record.data && record.data.games > 0 ? (
          <p className="text-xs text-ink-dim">
            Games: {record.data.games} played, {record.data.wins} won
          </p>
        ) : null}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          {BOARDS.map((b) => (
            <div key={b.key} className="flex justify-between">
              <dt className="text-ink-faint">{b.label}</dt>
              <dd className="text-ink-dim">{stats.boards[b.key]}</dd>
            </div>
          ))}
        </dl>
        <div>
          <div className="mb-2 flex items-baseline justify-between text-2xs tracking-wide text-ink-faint uppercase">
            <span>Mana curve</span>
            <span className="normal-case">
              <span className="text-accent">Average</span> {stats.averageValue.toFixed(2)}
            </span>
          </div>
          <div className="grid h-24 grid-cols-8 items-end gap-x-1.5">
            {stats.curve.map((n, i) => (
              <Tip key={i} content={`${n} at ${i === 7 ? '7 or more' : i}`}>
                <div className="flex h-full flex-col justify-end">
                  <div className="rounded-sm bg-chart/80" style={{ height: `${(n / peak) * 100}%` }} />
                </div>
              </Tip>
            ))}
          </div>
          <div className="mt-1 grid grid-cols-8 gap-x-1.5 text-center text-2xs text-ink-faint">
            {stats.curve.map((_, i) => (
              <span key={i}>{i === 7 ? '7+' : i}</span>
            ))}
          </div>
        </div>
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-xs">
          {COLORS.map((c) => (
            <div key={c.key} className="flex justify-between">
              <dt className="text-ink-faint">{c.label}</dt>
              <dd className="text-ink-dim">{stats.colors[c.key]}</dd>
            </div>
          ))}
        </dl>
        <dl className="space-y-1 text-xs">
          {stats.types.map((t) => (
            <div key={t.type} className="flex justify-between">
              <dt className="text-ink-faint">{t.type}</dt>
              <dd className="text-ink-dim">{t.count}</dd>
            </div>
          ))}
        </dl>
        <dl className="grid grid-cols-3 gap-x-4 gap-y-1 text-xs">
          {[
            { label: 'Lands', value: stats.lands },
            { label: 'Creatures', value: stats.creatures },
            { label: 'Other', value: stats.otherSpells },
          ].map((s) => (
            <div key={s.label} className="flex justify-between">
              <dt className="text-ink-faint">{s.label}</dt>
              <dd className="text-ink-dim">{s.value}</dd>
            </div>
          ))}
        </dl>
        <div>
          <div className="mb-2 flex justify-between text-2xs tracking-wide text-ink-faint uppercase">
            <span>Mana</span>
            <span>Symbols / sources</span>
          </div>
          <dl className="space-y-1 text-xs">
            {COLORS.filter((c) => stats.pips[c.key] || stats.sources[c.key]).map((c) => {
              const total = Math.max(1, ...COLORS.map((x) => stats.pips[x.key]))
              return (
                <div key={c.key} className="flex items-center gap-2">
                  <dt className="w-16 text-ink-faint">{c.label}</dt>
                  <dd className="h-1.5 grow overflow-hidden rounded-full bg-raised">
                    <div className="h-full bg-accent/70" style={{ width: `${(stats.pips[c.key] / total) * 100}%` }} />
                  </dd>
                  <dd className="w-14 text-right text-ink-dim">
                    {stats.pips[c.key]} / {stats.sources[c.key]}
                  </dd>
                </div>
              )
            })}
          </dl>
        </div>
        <div className="text-xs">
          <div className="flex justify-between">
            <span className="text-ink-faint">Bracket</span>
            <span className="text-ink-dim">{stats.bracket}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-faint">Game Changers</span>
            <span className="text-ink-dim">{stats.gameChangers.length}</span>
          </div>
          {stats.gameChangers.length ? (
            <p className="mt-1 text-2xs text-ink-faint">
              {stats.gameChangers.map((name, i) => {
                const card = findCardByName(cards, name)
                return (
                  <Fragment key={name}>
                    {i > 0 ? ', ' : ''}
                    {card ? (
                      <CardLink card={card} className="text-2xs text-ink-faint hover:underline">
                        {name}
                      </CardLink>
                    ) : (
                      name
                    )}
                  </Fragment>
                )
              })}
            </p>
          ) : null}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          {RARITIES.filter((r) => stats.rarities[r]).map((r) => (
            <div key={r} className="flex justify-between">
              <dt className="text-ink-faint capitalize">{r}</dt>
              <dd className="text-ink-dim">{stats.rarities[r]}</dd>
            </div>
          ))}
        </dl>
        {stats.price > 0 ? (
          <div className="text-xs">
            <div className="flex justify-between">
              <span className="text-accent">Price</span>
              <span className="text-ink-dim">${stats.price.toFixed(2)}</span>
            </div>
            <dl className="mt-1 space-y-0.5">
              {stats.dearest.map((d) => {
                const card = findCardByName(cards, d.name)
                return (
                  <div key={d.name} className="flex justify-between gap-2">
                    <dt className="min-w-0 truncate text-ink-faint">
                      {card ? (
                        <CardLink card={card} className="text-ink-faint hover:underline">
                          {d.name}
                        </CardLink>
                      ) : (
                        d.name
                      )}
                    </dt>
                    <dd className="shrink-0 text-ink-dim">
                      ${d.price.toFixed(2)} <span className="text-ink-faint">{Math.round(d.share * 100)}%</span>
                    </dd>
                  </div>
                )
              })}
            </dl>
          </div>
        ) : null}
      </PanelBody>
    </Section>
  )
}

/** A print of this deck, laid out with the preset used last. */
function PrintButton({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button className="w-full" onClick={() => setOpen(true)} disabled={deck.cards.length === 0}>
        <Printer />
        Make a print
      </Button>
      <MakePrint deck={deck} open={open} onOpenChange={setOpen} />
    </>
  )
}

/** The deck's prints, newest change first, with the button that makes another. */
function DeckPrints({ deck }: { deck: Deck }) {
  const prints = usePrints()
  const mine = prints.data?.filter((p) => p.deck_id === deck.id) ?? []
  return (
    <Section title="Prints" icon={Printer} count={mine.length}>
      {mine.length ? (
        <ul className="divide-y divide-line">
          {mine.map((p) => (
            <li key={p.id}>
              <Link to={`/prints/${p.id}`} className="flex items-center gap-2.5 px-4 py-2 text-xs hover:bg-raised/60">
                {p.cover ? (
                  <ArtImg src={p.cover} className="h-7 w-9 shrink-0 rounded-sm object-cover" />
                ) : (
                  <span className="h-7 w-9 shrink-0 rounded-sm bg-raised" />
                )}
                <span className="min-w-0 grow">
                  <span className="block text-ink">
                    <Clip>{p.name}</Clip>
                  </span>
                  <span className="block text-2xs text-ink-faint">
                    {p.cards} cards, {p.sheets} {p.sheets === 1 ? 'sheet' : 'sheets'}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={mine.length ? 'border-t border-line p-3' : 'p-3'}>
        <PrintButton deck={deck} />
      </div>
    </Section>
  )
}

/**
 * The printing picker on a deck card, opened from its menu: Scryfall's printings of the card,
 * one to pick. The pick is the deck card's new printing, saved on the deck at once; a deck holds
 * no art of its own.
 */
function DeckPrinting({ deck }: { deck: Deck }) {
  const win = useAddressWindow('art')
  const card = deck.cards.find((c) => String(c.id) === win.value)
  const change = useDeckChange(deck.id, (printing: string) =>
    api<Deck>(`/api/decks/${deck.id}/cards/${card?.id ?? 0}`, { method: 'PATCH', body: { printing } }),
  )
  if (!card) return null
  const close = () => win.close()
  return (
    <ArtPicker
      slot={{ card: card.card.id, face: 0, art: null }}
      card={card.card}
      scryfallOnly
      onClose={close}
      onChoose={(next) => change.mutate(next.card)}
    />
  )
}
