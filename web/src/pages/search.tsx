import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowUp,
  ChartColumn,
  FileText,
  Gem,
  ListFilter,
  Palette,
  Plus,
  Scale,
  Search as SearchIcon,
} from 'lucide-react'
import { memo, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { dealFrom } from '@/lib/deal'
import { CardDialog } from '@/components/card-dialog'
import { CardLink } from '@/components/card-preview'
import { CardTable } from '@/components/card-table'
import { CardPicture } from '@/components/flip-card'
import { Choice, Combobox } from '@/components/choice'
import { Clip, Notice, Page, PageHeader, Section, Segmented } from '@/components/layout'
import { ManaCost, ManaSymbol } from '@/components/mana'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { useIsMobile } from '@/hooks/use-mobile'
import { api, errorText } from '@/lib/api'
import { canLead } from '@/lib/commander'
import { controlClass } from '@/lib/control'
import { cn } from '@/lib/utils'
import { BOARDS, addLine, settled, useCreateDeck, useDecks, type CardView, type Deck } from '@/lib/decks'
import { useGlint } from '@/lib/done'
import { useOpenCard } from '@/lib/open-card'
import { settleAfterSearch } from '@/lib/search-focus'
import {
  COLOUR_MODES,
  COMPARE,
  EMPTY,
  SPOILERS,
  searchPress,
  spoilersSort,
  toQuery,
  toggleColour,
  type Filters,
} from '@/lib/search-query'
import { Option, Panel } from '@/components/panel'
import { ResultStatsPanel } from '@/components/result-stats-panel'

interface SearchPage {
  cards: CardView[]
  total: number
  has_more: boolean
}

const VIEWS = [
  { value: 'art', label: 'Art' },
  { value: 'table', label: 'Table' },
] as const
const ORDERS = [
  { value: 'name', label: 'Name' },
  { value: 'cmc', label: 'Mana value' },
  { value: 'released', label: 'Release' },
  { value: 'usd', label: 'Price' },
  { value: 'rarity', label: 'Rarity' },
  { value: 'color', label: 'Colour' },
  { value: 'edhrec', label: 'EDHREC rank' },
  { value: 'set', label: 'Set' },
  { value: 'artist', label: 'Artist' },
  { value: 'spoiled', label: 'Spoiled' },
] as const
const COLOURS = ['W', 'U', 'B', 'R', 'G', 'C'] as const
const RARITY = ['common', 'uncommon', 'rare', 'mythic'] as const
const FORMATS = [
  'commander',
  'standard',
  'pioneer',
  'modern',
  'legacy',
  'vintage',
  'pauper',
  'brawl',
  'oathbreaker',
] as const

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const view = params.get('view') === 'table' ? 'table' : 'art'
  const order = params.get('order') ?? ''
  const dir = params.get('dir') === 'desc' ? 'desc' : 'asc'
  const [draft, setDraft] = useState(q)
  // Home's "All spoilers in Search" arrives with the Spoilers chip on.
  const fromLink = (query: string) => (query === toQuery(SPOILERS) ? SPOILERS : EMPTY)
  const [filters, setFilters] = useState<Filters>(() => fromLink(q))
  // A query from elsewhere, such as a link in a card's preview, fills the box; filters that did not
  // make it are cleared.
  const [seen, setSeen] = useState(q)
  if (seen !== q) {
    setSeen(q)
    setDraft(q)
    if (q !== toQuery(filters)) setFilters(fromLink(q))
  }
  const set = (key: string, value: string, fallback: string) =>
    setParams(
      (p) => {
        if (value === fallback) p.delete(key)
        else p.set(key, value)
        return p
      },
      { replace: true },
    )
  const isMobile = useIsMobile()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const resultsTop = useRef<HTMLDivElement>(null)
  const results = useInfiniteQuery({
    queryKey: ['search', q, order, dir],
    enabled: q.trim().length > 0,
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<SearchPage>(
        `/api/cards/search?${new URLSearchParams({
          q,
          page: String(pageParam),
          // The direction goes on its own too: the arrow turns the list before a sort is chosen.
          dir,
          ...(order ? { order } : {}),
        })}`,
      ),
    getNextPageParam: (last, pages) => (last.has_more ? pages.length + 1 : undefined),
  })
  // One list from the pages, built once, so typing in the box does not draw every card again.
  const cards = useMemo(() => results.data?.pages.flatMap((p) => p.cards) ?? [], [results.data])
  const total = results.data?.pages[0]?.total ?? 0
  const search = (query: string) => {
    setDraft(query)
    const next = searchPress(query, q)
    // The same words as the last search leave the address alone, so the search is asked again;
    // a failed search has no other way to run.
    if (next === null) void results.refetch()
    else set('q', next, '')
  }
  // Pressing Search on a phone leaves the user at the first result, not at the box they typed in.
  const submit = () => {
    search(draft)
    settleAfterSearch({
      scrolled: window.scrollY > 0,
      active: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      anchor: resultsTop.current,
    })
  }

  const clear = () => {
    setFilters(EMPTY)
    setDraft('')
  }
  // The query box follows the filters; it can still be typed in by hand after.
  const changeFilters = (f: Filters) => {
    // Spoilers come newest spoiled first, unless a sort is already chosen. One change of the
    // address: two in a row would let the second drop the first.
    const sort = spoilersSort(f.spoilers, filters.spoilers, order)
    if (sort) {
      setParams(
        (p) => {
          p.set('order', sort.order)
          p.set('dir', sort.dir)
          return p
        },
        { replace: true },
      )
    }
    setFilters(f)
    setDraft(toQuery(f))
  }
  const resultsBlock = (
    <div ref={resultsTop} className="min-w-0 space-y-6">
      {!q ? (
        <Notice>Search something</Notice>
      ) : results.isLoadingError ? (
        // Only a failure with nothing to show replaces the results; a failed More says so beside them.
        <Notice tone="bad">{errorText(results.error)}</Notice>
      ) : results.isPending ? (
        <Loading label="Searching cards" />
      ) : cards.length === 0 ? (
        <Notice>No cards match</Notice>
      ) : (
        <Section
          title="Results"
          icon={SearchIcon}
          count={total}
          action={
            <div className="flex items-center gap-1.5">
              <Choice
                label="Sort"
                className="h-7"
                value={order}
                options={ORDERS}
                none="Sort"
                onChange={(v) => set('order', v, '')}
              />
              <button
                type="button"
                aria-label={dir === 'asc' ? 'Ascending' : 'Descending'}
                className={controlClass()}
                onClick={() => set('dir', dir === 'asc' ? 'desc' : 'asc', 'asc')}
              >
                {dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
              </button>
            </div>
          }
        >
          {view === 'art' ? <Art cards={cards} /> : <Table cards={cards} />}
          {results.hasNextPage ? (
            <div className="border-t border-line p-3 text-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  // The cards stay on screen when More fails, so the failure gets a toast of its own.
                  void results
                    .fetchNextPage({ throwOnError: true })
                    .catch((error: unknown) => toast.error(errorText(error)))
                }}
                busy={results.isFetchingNextPage}
                busyLabel="Loading"
              >
                More
              </Button>
            </div>
          ) : null}
        </Section>
      )}
    </div>
  )
  return (
    <Page>
      <PageHeader title="Search" icon={SearchIcon}>
        <Segmented label="View" value={view} options={VIEWS} onChange={(v) => set('view', v, 'art')} />
      </PageHeader>
      {isMobile ? (
        <>
          <div className="space-y-6">
            <MobileSearchBar
              draft={draft}
              onDraft={setDraft}
              onSearch={submit}
              onClear={clear}
              onOpenFilters={() => setFiltersOpen(true)}
            />
            {cards.length ? <MobileStats cards={cards} /> : null}
            {resultsBlock}
          </div>
          <FiltersSheet
            open={filtersOpen}
            onOpenChange={setFiltersOpen}
            filters={filters}
            onChange={changeFilters}
            draft={draft}
            onDraft={setDraft}
            onSearch={submit}
          />
        </>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
          {resultsBlock}
          <FilterColumn
            stats={cards.length ? <ResultStatsPanel cards={cards} /> : null}
            filters={filters}
            onChange={changeFilters}
            draft={draft}
            onDraft={setDraft}
            onSearch={() => search(draft)}
            onClear={clear}
          />
        </div>
      )}
      <CardDialog cards={cards} />
    </Page>
  )
}

function Toggles({
  values,
  chosen,
  onChange,
  render,
  className = '',
}: {
  values: readonly string[]
  chosen: string[]
  onChange: (next: string[]) => void
  render: (v: string) => React.ReactNode
  className?: string
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {values.map((v) => {
        const on = chosen.includes(v)
        return (
          <button
            key={v}
            type="button"
            aria-pressed={on}
            className={cn(controlClass(on), !on && 'opacity-60', className)}
            onClick={() => onChange(on ? chosen.filter((x) => x !== v) : [...chosen, v])}
          >
            {render(v)}
          </button>
        )
      })}
    </div>
  )
}

/** The search built from fields, in panels as on a print, with Search and Clear pinned below them. */
function FilterColumn({
  stats,
  filters,
  onChange,
  draft,
  onDraft,
  onSearch,
  onClear,
}: {
  /** The results statistics, below the filters while there are results. */
  stats: React.ReactNode
  filters: Filters
  onChange: (f: Filters) => void
  draft: string
  onDraft: (q: string) => void
  onSearch: () => void
  onClear: () => void
}) {
  return (
    <form
      data-side-column="lg"
      className="flex flex-col gap-4 lg:self-stretch"
      onSubmit={(e) => {
        e.preventDefault()
        onSearch()
      }}
    >
      {/* At tablet widths (lg up to xl) dvh minus 16rem keeps the list above the sticky
          Search box while the Android toolbar resizes the viewport; xl and up keep
          today's svh height. */}
      <div className="space-y-4 lg:sticky lg:top-[max(1rem,var(--edge-top))] lg:overflow-y-auto lg:max-xl:max-h-[calc(100dvh-16rem)] xl:max-h-[calc(100svh-7.5rem)]">
        <FilterFields filters={filters} onChange={onChange} />
        {stats}
      </div>
      <div className="lg:sticky lg:bottom-4 lg:mt-auto">
        <div className="space-y-2 rounded-xl border border-line bg-surface p-3 shadow-raised">
          <Input
            aria-label="Search cards"
            placeholder="t:goblin c:r mv<=2"
            className="h-8 font-mono text-xs"
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" className="grow" disabled={!draft.trim()}>
              <SearchIcon />
              Search
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onClear}>
              Clear
            </Button>
          </div>
        </div>
      </div>
    </form>
  )
}

/** The filter panels themselves: the same fields in the column beside the results and in the phone's sheet. */
function FilterFields({ filters: f, onChange }: { filters: Filters; onChange: (f: Filters) => void }) {
  const set =
    <K extends keyof Filters>(key: K) =>
    (v: Filters[K]) =>
      onChange({ ...f, [key]: v })
  const choices = useQuery({
    queryKey: ['search-choices'],
    queryFn: () => api<{ sets: { code: string; name: string }[]; keywords: string[] }>('/api/cards/choices'),
    staleTime: Infinity,
  })
  const sets = (choices.data?.sets ?? []).map((s) => ({ value: s.code, label: `${s.name} (${s.code.toUpperCase()})` }))
  const keywords = (choices.data?.keywords ?? []).filter((k) => !f.keywords.includes(k))
  const text = (key: 'name' | 'text' | 'type' | 'vibe', placeholder: string) => (
    <Input
      aria-label={placeholder}
      className="h-8 text-xs"
      placeholder={placeholder}
      value={f[key]}
      onChange={(e) => set(key)(e.target.value)}
    />
  )
  const used = (...on: unknown[]) => on.filter((v) => (Array.isArray(v) ? v.length > 0 : Boolean(v))).length
  return (
    <>
      <Panel
        id="search-card"
        title="Card"
        icon={FileText}
        defaultOpen
        count={used(
          f.name.trim(),
          f.text.trim(),
          f.type.trim(),
          f.vibe.trim(),
          f.set,
          f.keywords,
          f.commanders,
          f.spoilers,
        )}
      >
        <Option title="Spoilers">
          <Toggles
            values={['only']}
            chosen={f.spoilers ? ['only'] : []}
            onChange={(next) => set('spoilers')(next.length > 0)}
            render={() => 'Spoilers'}
          />
        </Option>
        <Option title="Name">{text('name', 'Sol Ring')}</Option>
        <Option title="Text">{text('text', 'draw a card')}</Option>
        <Option title="Type">{text('type', 'legendary creature')}</Option>
        <Option title="Vibe">{text('vibe', 'forest flower')}</Option>
        <Option title="Set">
          <Combobox
            label="Set"
            value={f.set}
            options={sets}
            none="Any set"
            placeholder="Find a set"
            onChange={set('set')}
          />
        </Option>
        <Option title="Keywords">
          <Combobox
            label="Add a keyword"
            value=""
            options={keywords}
            placeholder="Add a keyword"
            onChange={(k) => set('keywords')([...f.keywords, k])}
          />
          {f.keywords.length > 0 && (
            <div className="mt-1.5">
              <Toggles values={f.keywords} chosen={f.keywords} onChange={set('keywords')} render={(k) => k} />
            </div>
          )}
        </Option>
        <label className="flex items-center justify-between gap-3 text-xs text-ink-dim">
          Commanders only
          <Switch checked={f.commanders} onCheckedChange={set('commanders')} />
        </label>
      </Panel>
      <Panel defaultOpen id="search-colours" title="Colours" icon={Palette} count={used(f.colours)}>
        <Option title="Colours">
          <Toggles
            values={COLOURS}
            chosen={f.colours}
            onChange={(next) => set('colours')(toggleColour(f.colours, next))}
            className="size-9 justify-center px-0"
            render={(c) => <ManaSymbol symbol={`{${c}}`} className="size-6 shrink-0" />}
          />
        </Option>
        <Option title="Match">
          <Segmented label="Colour match" value={f.colourMode} options={COLOUR_MODES} onChange={set('colourMode')} />
        </Option>
      </Panel>
      <Panel defaultOpen id="search-cost" title="Cost and rarity" icon={Gem} count={used(f.value.trim(), f.rarity)}>
        <Option title="Mana value">
          <div className="flex gap-2">
            <Choice
              label="Compare"
              value={f.valueOp}
              options={COMPARE}
              onChange={(v) => set('valueOp')(v as Filters['valueOp'])}
            />
            <Input
              aria-label="Mana value"
              className="h-8 w-20 text-xs"
              inputMode="numeric"
              value={f.value}
              onChange={(e) => set('value')(e.target.value)}
            />
          </div>
        </Option>
        <Option title="Rarity">
          <Toggles
            values={RARITY}
            chosen={f.rarity}
            onChange={set('rarity')}
            render={(r) => <span className="capitalize">{r}</span>}
          />
        </Option>
      </Panel>
      <Panel defaultOpen id="search-format" title="Format" icon={Scale} count={used(f.format, f.gameChangers)}>
        <Option title="Legal in">
          <Choice
            label="Legal in"
            className="w-full"
            value={f.format}
            options={FORMATS.map((fm) => ({ value: fm, label: fm.charAt(0).toUpperCase() + fm.slice(1) }))}
            none="Any format"
            onChange={set('format')}
          />
        </Option>
        <Option title="Game Changers">
          <Toggles
            values={['only']}
            chosen={f.gameChangers ? ['only'] : []}
            onChange={(next) => set('gameChangers')(next.length > 0)}
            render={() => 'Only Game Changers'}
          />
        </Option>
      </Panel>
    </>
  )
}

/** The search controls on a phone, above the results: the box with Search and Clear, and next to
 * them the button that opens the filter panels over the page. */
export function MobileSearchBar({
  draft,
  onDraft,
  onSearch,
  onClear,
  onOpenFilters,
}: {
  draft: string
  onDraft: (q: string) => void
  onSearch: () => void
  onClear: () => void
  onOpenFilters: () => void
}) {
  return (
    <form
      className="space-y-2 rounded-xl border border-line bg-surface p-3 shadow-raised"
      onSubmit={(e) => {
        e.preventDefault()
        onSearch()
      }}
    >
      <Input
        aria-label="Search cards"
        placeholder="t:goblin c:r mv<=2"
        className="h-11 font-mono text-xs max-md:text-base"
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" className="grow" disabled={!draft.trim()}>
          <SearchIcon />
          Search
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClear}>
          Clear
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onOpenFilters}>
          <ListFilter />
          Filters
        </Button>
      </div>
    </form>
  )
}

/** The results statistics on a phone: under the search controls, above the results, closed until tapped. */
export function MobileStats({ cards }: { cards: CardView[] }) {
  const [shown, setShown] = useState(false)
  if (shown) return <ResultStatsPanel cards={cards} />
  return (
    <button type="button" onClick={() => setShown(true)} className={cn(controlClass(), 'w-full')}>
      <ChartColumn className="size-3.5" />
      Results statistics
    </button>
  )
}

/** The filter panels over the page on a phone. They are the page's own state, so closing the sheet
 * loses nothing. */
export function FiltersSheet({
  open,
  onOpenChange,
  filters,
  onChange,
  draft,
  onDraft,
  onSearch,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  filters: Filters
  onChange: (f: Filters) => void
  draft: string
  onDraft: (q: string) => void
  onSearch: () => void
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" icon={ListFilter} title="Filters">
        <FilterSheetBody
          filters={filters}
          onChange={onChange}
          draft={draft}
          onDraft={onDraft}
          onSearch={onSearch}
          onClose={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  )
}

/** The inside of the sheet: the panels scroll, and the footer holds the query they build and a
 * Search that searches and closes the sheet. */
export function FilterSheetBody({
  filters,
  onChange,
  draft,
  onDraft,
  onSearch,
  onClose,
}: {
  filters: Filters
  onChange: (f: Filters) => void
  draft: string
  onDraft: (q: string) => void
  onSearch: () => void
  onClose: () => void
}) {
  return (
    <form
      className="flex min-h-0 grow flex-col"
      onSubmit={(e) => {
        e.preventDefault()
        onSearch()
        onClose()
      }}
    >
      <div className="min-h-0 grow space-y-4 overflow-y-auto px-4 pt-4">
        <FilterFields filters={filters} onChange={onChange} />
      </div>
      <SheetFooter className="border-t border-line bg-surface pb-[calc(1rem+var(--edge-bottom))]">
        <Input
          aria-label="Built query"
          placeholder="t:goblin c:r mv<=2"
          className="h-11 font-mono text-xs max-md:text-base"
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
        />
        <Button type="submit" disabled={!draft.trim()}>
          <SearchIcon />
          Search
        </Button>
      </SheetFooter>
    </form>
  )
}

// Wrapped in memo: typing in the search box draws the page again, and the cards have not changed.
const Art = memo(function Art({ cards }: { cards: CardView[] }) {
  const { open } = useOpenCard()
  return (
    <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {cards.map((c, i) => (
        <div
          key={c.id}
          ref={dealFrom}
          className="deal min-w-0"
          style={{ '--i': Math.min(i, 12) } as React.CSSProperties}
        >
          {/* Card-shaped while it loads, so a row never collapses to the names. */}
          <CardPicture
            front={c.image}
            back={c.back_image}
            alt={c.name}
            imgClassName="aspect-[63/88] w-full rounded-[4.75%/3.5%] border border-line-strong bg-raised text-transparent"
            onOpen={() => open(c.id)}
            buttonProps={{ className: 'block w-full cursor-pointer' }}
          />
          <div className="mt-1.5 flex items-center gap-1.5 text-xs">
            <span className="min-w-0 grow text-ink-dim">
              <Clip>
                <CardLink card={c} className="text-xs text-ink-dim hover:underline" />
              </Clip>
            </span>
            <AddToDeck card={c} />
          </div>
        </div>
      ))}
    </div>
  )
})

// Wrapped in memo, as Art is.
const Table = memo(function Table({ cards }: { cards: CardView[] }) {
  const { open } = useOpenCard()
  return (
    <>
      <div className="max-md:hidden">
        <CardTable
          onOpen={(card) => open(card.id)}
          rows={cards.map((c) => ({ key: c.id, card: c, actions: <AddToDeck card={c} /> }))}
        />
      </div>
      <MobileList cards={cards} />
    </>
  )
})
/** The results table on a phone: one row per card with its name, mana cost, type and set,
 * the row opening the card. The same cards feed it; the table above is hidden below 768 px. */
function MobileList({ cards }: { cards: CardView[] }) {
  const { open } = useOpenCard()
  return (
    <ul className="divide-y divide-line md:hidden">
      {cards.map((c) => (
        <li key={c.id} className="flex items-center gap-2 px-4 py-2.5">
          <button type="button" onClick={() => open(c.id)} className="min-w-0 grow cursor-pointer text-left">
            <span className="block text-sm font-medium break-words text-ink">{c.name}</span>
            <span className="block text-xs break-words text-ink-dim">{c.type_line}</span>
            <span className="mt-1 flex items-center gap-2 text-2xs text-ink-faint">
              <ManaCost cost={c.mana_cost} />
              <span className="font-mono uppercase">
                {c.set} {c.collector_number}
              </span>
            </span>
          </button>
          <AddToDeck card={c} />
        </li>
      ))}
    </ul>
  )
}

/** Adds a card to a board of any deck, or makes a new deck from it, through the same import a
 * pasted line uses. */
function AddToDeck({ card }: { card: CardView }) {
  const decks = useDecks()
  const create = useCreateDeck()
  const navigate = useNavigate()
  const [making, setMaking] = useState(false)
  const [name, setName] = useState('')
  // The + glints its star for a moment once the card has gone into a deck.
  const [added, lightAdded] = useGlint()
  /** One copy under the board's heading: the importer puts cards where the heading says, and it accepts exactly these. */
  const importTo = (deckId: number, heading: string) =>
    api<Deck>(`/api/decks/${deckId}/import`, {
      method: 'POST',
      body: { text: addLine(card, heading) },
    }).then((updated) => {
      settled(updated)
      return updated
    })
  const addTo = async (deckId: number, label: string) => {
    try {
      await importTo(deckId, label)
      lightAdded()
    } catch (error) {
      toast.error(errorText(error))
    }
  }
  const makeDeck = async () => {
    const deckName = name.trim()
    if (!deckName) return
    let deck: Deck
    try {
      deck = await create.mutateAsync({ name: deckName })
    } catch {
      // useCreateDeck shows its own error toast; the dialog stays open to retry.
      return
    }
    setMaking(false)
    // The card leads the new deck when it can, otherwise it waits in the Mainboard.
    try {
      await importTo(deck.id, canLead(card) ? 'Commander' : 'Mainboard')
    } catch {
      toast.error(`${deckName} was made but ${card.name} was not added: the deck is empty`)
      return
    }
    toast.success(`${deckName} made with ${card.name}`, {
      action: { label: 'Open', onClick: () => navigate(`/decks/${deck.id}`) },
    })
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`Add ${card.name} to a deck`} className={controlClass()}>
            {added ? <span aria-hidden className="glint-star size-3.5" /> : <Plus className="size-3.5" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="text-2xs text-ink-faint uppercase">Add to</DropdownMenuLabel>
          {decks.data?.length ? (
            decks.data.map((d) => (
              <DropdownMenuSub key={d.id}>
                <DropdownMenuSubTrigger>{d.name}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {BOARDS.map((b) => (
                    <DropdownMenuItem key={b.key} onSelect={() => void addTo(d.id, b.label)}>
                      {b.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))
          ) : (
            <DropdownMenuItem disabled>No decks yet</DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setName(card.name)
              setMaking(true)
            }}
          >
            <Plus />
            New deck from this card
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={making} onOpenChange={(open) => !open && setMaking(false)}>
        <AlertDialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void makeDeck()
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>New deck from {card.name}</AlertDialogTitle>
            </AlertDialogHeader>
            <Input
              className="my-4"
              aria-label="Deck name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button type="submit" disabled={!name.trim() || create.isPending}>
                Create
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
