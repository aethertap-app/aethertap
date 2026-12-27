import { useInfiniteQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { Loading, TapIcon } from '@/components/aethertap'
import { Notice, Segmented, Tip } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { api, errorText } from '@/lib/api'
import { mpcImage, type CardView } from '@/lib/decks'
import { GOOD_DPI, faceName, isToken, type MpcArt, type Slot } from '@/lib/prints'
import { useScans, type Scans } from '@/lib/mpc-scans'
import { Choice as ListChoice, Combobox } from '@/components/choice'
import { cn } from '@/lib/utils'

/** Scryfall's PNG is 745 pixels across a 63 mm card. */
const SCRYFALL_DPI = Math.round(745 / (63 / 25.4))

function Choice({
  src,
  label,
  note,
  current,
  onPick,
}: {
  src: string | null
  label: string
  note: React.ReactNode
  current: boolean
  onPick: () => void
}) {
  // A scan whose file Google Drive will not give out cannot be printed either.
  const [broken, setBroken] = useState(false)
  return (
    <button
      type="button"
      aria-pressed={current}
      className="min-w-0 cursor-pointer text-left disabled:cursor-not-allowed disabled:opacity-50"
      disabled={broken}
      onClick={onPick}
    >
      <div
        className={
          current
            ? 'relative rounded-[4.75%/3.5%] border border-line-strong ring-2 ring-accent'
            : 'relative rounded-[4.75%/3.5%] border border-line-strong hover:ring-2 hover:ring-line-strong'
        }
      >
        {/* Tap to pick: the chosen art's small card taps right and fills violet. */}
        <span className="absolute right-1 bottom-1 grid size-5 place-items-center rounded bg-ground/85 text-ink-dim">
          <TapIcon className="size-4" />
        </span>
        {src && !broken ? (
          <img
            src={src}
            alt={label}
            loading="lazy"
            className="aspect-[63/88] w-full rounded-[4.75%/3.5%] border border-line-strong object-cover"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="grid aspect-[63/88] w-full place-items-center rounded-card bg-raised text-2xs text-ink-faint">
            {broken ? 'Not available' : null}
          </div>
        )}
      </div>
      <div className="mt-1 truncate text-2xs text-ink-faint">{note}</div>
    </button>
  )
}

function Pick({
  label,
  value,
  options,
  onChange,
  every,
  className,
}: {
  label: string
  value: string
  options: string[]
  onChange: (v: string) => void
  every: string
  className?: string
}) {
  // A long list is searched, a short one is a Select.
  const Kind = options.length > 10 ? Combobox : ListChoice
  return (
    <Kind
      label={label}
      className={cn('h-7 w-auto max-w-56 max-md:min-h-11', className)}
      value={value}
      options={options}
      none={every}
      onChange={onChange}
    />
  )
}

const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b))

const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'any', label: 'Any language' },
  { value: 'ja', label: 'Japanese' },
  { value: 'de', label: 'German' },
  { value: 'fr', label: 'French' },
  { value: 'it', label: 'Italian' },
  { value: 'es', label: 'Spanish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'ko', label: 'Korean' },
  { value: 'ru', label: 'Russian' },
  { value: 'zhs', label: 'Chinese' },
] as const

const FRAMES: Record<string, string> = {
  '1993': '1993',
  '1997': '1997',
  '2003': '2003',
  '2015': 'Modern',
  future: 'Future',
}

const ACROSS = 'lg:grid-cols-6 2xl:grid-cols-8'

/** The printings of a card, filtered, one to pick; a page at a time, with More for the rest, as
 * basic lands have many hundreds of them. */
export function ScryfallChoices({
  card,
  slot,
  noArt = false,
  across = ACROSS,
  onPick,
}: {
  card: CardView
  slot: Slot
  noArt?: boolean
  /** How many stand side by side from a laptop up. */
  across?: string
  onPick: (printing: CardView) => void
}) {
  const [lang, setLang] = useState('en')
  const q = `oracleid:${card.oracle_id} include:extras lang:${lang}`
  const prints = useInfiniteQuery({
    // Its own key: the card window reads the same address as one page only.
    queryKey: ['search', q, true, 'pages'],
    enabled: Boolean(card.oracle_id),
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<{ cards: CardView[]; total: number; has_more: boolean }>(
        `/api/cards/search?${new URLSearchParams({ q, prints: 'true', page: String(pageParam) })}`,
      ),
    getNextPageParam: (last, pages) => (last.has_more ? pages.length + 1 : undefined),
  })
  const [artist, setArtist] = useState('')
  const [frame, setFrame] = useState('')
  const [border, setBorder] = useState('')
  const [effect, setEffect] = useState('')
  const [fullArt, setFullArt] = useState(false)
  const [set, setSet] = useState('')
  const cards = useMemo(() => prints.data?.pages.flatMap((p) => p.cards) ?? [], [prints.data])
  const shown = cards.filter(
    (p) =>
      (!artist || p.artist === artist) &&
      (!frame || p.frame === frame) &&
      (!border || p.border_color === border) &&
      (!effect || p.frame_effects.includes(effect)) &&
      (!fullArt || p.full_art) &&
      (!set || `${p.set} ${p.set_name}`.toLowerCase().includes(set.toLowerCase())),
  )
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ListChoice
          label="Language"
          className="h-7 max-md:min-h-11"
          value={lang}
          options={LANGUAGES}
          onChange={setLang}
        />
        <Pick
          label="Artist"
          value={artist}
          options={distinct(cards.map((c) => c.artist))}
          onChange={setArtist}
          every="Every artist"
        />
        <ListChoice
          label="Frame"
          className="h-7 max-md:min-h-11"
          value={frame}
          options={distinct(cards.map((c) => c.frame)).map((f) => ({ value: f, label: FRAMES[f] ?? f }))}
          none="Every frame"
          onChange={setFrame}
        />
        <Pick
          label="Border"
          value={border}
          options={distinct(cards.map((c) => c.border_color))}
          onChange={setBorder}
          every="Every border"
        />
        <Pick
          label="Frame effect"
          value={effect}
          options={distinct(cards.flatMap((c) => c.frame_effects))}
          onChange={setEffect}
          every="Every effect"
        />
        <label className="flex items-center gap-2 text-xs text-ink-dim">
          <Switch checked={fullArt} onCheckedChange={setFullArt} />
          Full art
        </label>
        <Input
          aria-label="Set"
          placeholder="Set"
          className="h-7 w-32 text-xs max-md:min-h-11"
          value={set}
          onChange={(e) => setSet(e.target.value)}
        />
        <span className="text-xs text-ink-faint">
          {shown.length} of {prints.data?.pages[0]?.total ?? 0}
        </span>
      </div>
      {prints.isLoadingError ? (
        <Notice tone="bad">{errorText(prints.error)}</Notice>
      ) : !prints.data ? (
        <Loading size="panel" label="Looking for printings" className="min-h-72" />
      ) : (
        <>
          {shown.length === 0 ? (
            <Notice>No printings match</Notice>
          ) : (
            // Two columns on a phone; the ! beats the sm: step, which Tailwind sorts after max-md:.
            <div className={cn('grid grid-cols-3 gap-3 max-md:grid-cols-2! sm:grid-cols-4', across)}>
              {shown.map((p) => (
                <Choice
                  key={p.id}
                  src={(slot.face === 1 ? p.back_image : p.image) ?? p.image}
                  label={`${p.name}, ${p.set_name}`}
                  note={
                    <Tip content={`${p.set_name}, ${p.artist}`}>
                      <span>
                        {SCRYFALL_DPI} DPI ·{' '}
                        <span className="font-mono uppercase">
                          {p.set} {p.collector_number}
                        </span>
                      </span>
                    </Tip>
                  }
                  current={!noArt && !slot.art && p.id === slot.card}
                  onPick={() => onPick(p)}
                />
              ))}
            </div>
          )}
          {prints.hasNextPage ? (
            <div className="text-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void prints.fetchNextPage()}
                busy={prints.isFetchingNextPage}
                busyLabel="Loading"
                failed={prints.isError}
              >
                More
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

const DPI = [
  { value: '0', label: 'Any' },
  { value: '600', label: '600+' },
  { value: '800', label: '800+' },
  { value: '1200', label: '1200+' },
] as const

/** What MPC Autofill's scans are filtered by. In a phone's window each stands on a line of its own. */
export function ScanFilters({ scans, stacked = false }: { scans: Scans; stacked?: boolean }) {
  const { cards, filter, set } = scans
  const wide = stacked ? 'w-full max-w-none' : undefined
  return (
    <>
      <Segmented
        label="Minimum DPI"
        value={filter.dpi as (typeof DPI)[number]['value']}
        options={DPI}
        onChange={(dpi) => set({ dpi })}
        fill={stacked}
      />
      <Pick
        label="Language"
        className={wide}
        value={filter.language}
        options={distinct(cards.map((c) => c.language))}
        onChange={(language) => set({ language })}
        every="Every language"
      />
      <Pick
        label="Contributor"
        className={wide}
        value={filter.source}
        options={distinct(cards.map((c) => c.source))}
        onChange={(source) => set({ source })}
        every="Every contributor"
      />
      <Pick
        label="Tag"
        className={wide}
        value={filter.tag}
        options={distinct(cards.flatMap((c) => c.tags))}
        onChange={(tag) => set({ tag })}
        every="Every tag"
      />
      <Input
        aria-label="Name or artist"
        placeholder="Name or artist"
        className={cn('h-7 w-40 text-xs max-md:min-h-11', wide)}
        value={filter.text}
        onChange={(e) => set({ text: e.target.value })}
      />
    </>
  )
}

/** MPC Autofill's scans of a card, filtered, one to pick. */
export function MpcChoices({
  card,
  slot,
  across = ACROSS,
  onPick,
}: {
  card: CardView
  slot: Slot
  /** How many stand side by side from a laptop up. */
  across?: string
  onPick: (art: MpcArt) => void
}) {
  const scans = useScans(faceName(slot, card), isToken(card))
  const { results, shown } = scans
  if (results.isError) return <Notice tone="bad">{errorText(results.error)}</Notice>
  if (!results.data) return <Loading size="panel" label="Looking for art" className="min-h-72" />
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-dim">
        <ScanFilters scans={scans} />
        <span className="text-ink-faint">
          {shown.length} of {results.data.total}
        </span>
      </div>
      {shown.length === 0 ? (
        <Notice>No scans match</Notice>
      ) : (
        // Two columns on a phone; the ! beats the sm: step, which Tailwind sorts after max-md:.
        <div className={cn('grid grid-cols-3 gap-3 max-md:grid-cols-2! sm:grid-cols-4', across)}>
          {shown.map((c) => (
            <Choice
              key={c.id}
              src={mpcImage(c, 300)}
              label={c.name}
              note={
                <Tip content={`${c.name}, ${c.language}${c.tags.length ? `, ${c.tags.join(', ')}` : ''}`}>
                  <span>
                    <span className={c.dpi >= GOOD_DPI ? 'text-good' : ''}>{c.dpi} DPI</span> · {c.source}
                  </span>
                </Tip>
              }
              current={slot.art?.id === c.id}
              onPick={() => onPick({ id: c.id, name: c.name, dpi: c.dpi, source: c.source })}
            />
          ))}
        </div>
      )}
    </div>
  )
}
