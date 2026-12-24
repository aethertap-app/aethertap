import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Image as ImageIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Loading, TapIcon } from '@/components/aethertap'
import { Notice, Segmented, Tip } from '@/components/layout'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useAddressWindow } from '@/lib/address-window'
import { api, errorText } from '@/lib/api'
import { large } from '@/lib/art-crop'
import type { CardView } from '@/lib/decks'
import { CardLink } from '@/components/card-preview'
import { GOOD_DPI, faceName, isToken, slotImage, type MpcArt, type Print, type Slot } from '@/lib/prints'
import { controlClass } from '@/lib/control'
import { Choice as ListChoice, Combobox } from '@/components/choice'
import { cn } from '@/lib/utils'

interface MpcCard {
  id: string
  name: string
  dpi: number
  size: number
  language: string
  source: string
  tags: string[]
}

const SOURCES = [
  { value: 'scryfall', label: 'Scryfall' },
  { value: 'mpc', label: 'MPC Autofill' },
] as const

/** Scryfall's PNG is 745 pixels across a 63 mm card. */
const SCRYFALL_DPI = Math.round(745 / (63 / 25.4))

/** Picks what one slot prints: a Scryfall printing, or a community scan from MPC Autofill. A pick
 * applies at once and shows large on the left. */
export function ArtDialog({
  print,
  onSlots,
  onPrinting,
}: {
  print: Print
  onSlots: (slots: (Slot | null)[]) => void
  /** Called with the whole printing before onSlots when a Scryfall printing is picked, so the
   * page can show it until the save brings the server's data for it. */
  onPrinting: (card: CardView) => void
}) {
  const win = useAddressWindow('slot')
  const index = Number(win.value)
  const slot = win.value !== null ? print.slots[index] : undefined
  const card = slot ? print.cards[slot.card] : undefined
  const [all, setAll] = useState(true)
  const close = () => win.close()
  // Previous and next walk the filled slots, in print order.
  const filled = print.slots.flatMap((s, i) => (s ? [i] : []))
  const at = filled.indexOf(index)
  const go = (step: number) => {
    const next = filled[at + step]
    if (next === undefined) return
    win.swap(String(next))
  }
  const open = Boolean(slot && card)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      // Typing in a filter keeps its arrows.
      if (e.target instanceof Element && e.target.closest('input, select, textarea')) return
      if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (!slot || !card) return null
  // A slot with no art to print shows the placeholder: Scryfall has no picture of the face and
  // the slot holds no MPC art.
  const noArt = slotImage(slot, card) === null
  const choose = (next: Pick<Slot, 'card' | 'art' | 'by_hand' | 'not_found'>) => {
    const same = (s: Slot | null, i: number) => s && (all ? s.card === slot.card && s.face === slot.face : i === index)
    onSlots(print.slots.map((s, i) => (same(s, i) && s ? { ...s, ...next } : s)))
  }
  const copies = print.slots.filter((s) => s?.card === slot.card && s.face === slot.face).length
  return (
    <ArtPicker
      slot={slot}
      card={card}
      noArt={noArt}
      onClose={close}
      onChoose={choose}
      onPrinting={onPrinting}
      nav={
        <>
          <button
            type="button"
            aria-label="Previous card"
            className={controlClass()}
            disabled={at <= 0}
            onClick={() => go(-1)}
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span className="text-xs text-ink-faint tabular-nums">
            {at + 1} / {filled.length}
          </span>
          <button
            type="button"
            aria-label="Next card"
            className={controlClass()}
            disabled={at >= filled.length - 1}
            onClick={() => go(1)}
          >
            <ChevronRight className="size-3.5" />
          </button>
        </>
      }
      extra={
        copies > 1 ? (
          <label className="flex items-center gap-2 text-xs text-ink-dim">
            <Switch checked={all} onCheckedChange={setAll} />
            All {copies} copies
          </label>
        ) : null
      }
    />
  )
}

/**
 * The picker itself, for one face of one card: the current art large on the left, Scryfall's
 * printings or MPC Autofill's scans to choose from on the right. A choice applies at once.
 */
export function ArtPicker({
  slot,
  card,
  onClose,
  onChoose,
  onPrinting,
  nav,
  extra,
  noArt = false,
  scryfallOnly = false,
}: {
  /** The face shown and what it prints now: a printing's Scryfall id and any MPC art. */
  slot: Slot
  card: CardView
  onClose: () => void
  onChoose: (next: Pick<Slot, 'card' | 'art' | 'by_hand' | 'not_found'>) => void
  /** Called with the whole printing before onChoose when a Scryfall printing is picked; the
   * deck's picker does not set it. */
  onPrinting?: (card: CardView) => void
  nav?: React.ReactNode
  extra?: React.ReactNode
  /** The slot has no art to print: the placeholder carries the face's name, the caption says so
   * and no printing is marked current. A deck's picker never sets it. */
  noArt?: boolean
  /** Scryfall's printings only, without the Source switch: a deck card picks only its printing. */
  scryfallOnly?: boolean
}) {
  const [source, setSource] = useState<'scryfall' | 'mpc'>(scryfallOnly ? 'scryfall' : 'mpc')
  const big = noArt
    ? null
    : slot.art
      ? `/img/mpc/${slot.art.id}?w=900`
      : large(slot.face === 1 ? (card.back_image ?? null) : (card.image ?? null))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* On a phone the body fills the screen below the fixed header; the two columns stack with the
          image capped and the choices scrolling below. The name is the header's title, a card link. */}
      <DialogContent
        icon={ImageIcon}
        title={
          <>
            <CardLink card={card} className="hover:underline">
              {faceName(slot, card)}
            </CardLink>
            {card.back_image ? (
              <span className="ml-2 text-xs font-medium text-wait normal-case">
                {slot.face === 1 ? 'Back face' : 'Front face'}
              </span>
            ) : null}
          </>
        }
        actions={nav}
        className="h-[92svh] max-h-none w-[96vw] max-w-[96vw] max-md:w-full sm:max-w-[96vw]"
        bodyClassName="p-0"
      >
        <div className="grid h-full min-h-0 grid-cols-1 max-md:grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[minmax(0,38%)_minmax(0,1fr)]">
          <div className="flex min-h-0 flex-col gap-3 border-b border-line p-5 max-md:p-4 md:border-r md:border-b-0">
            <div className="flex min-h-0 grow items-center justify-center max-md:max-h-[33svh]">
              {big ? (
                // The slot deals the newly picked art in.
                <img
                  key={big}
                  src={big}
                  alt={card.name}
                  style={{ '--dx': 14, '--dy': 14 } as React.CSSProperties}
                  className="deal max-h-full max-w-full rounded-[4.75%/3.5%] border border-line-strong object-contain shadow-raised"
                />
              ) : (
                // A slot with no art to print: the placeholder carries the face's name.
                <div className="grid aspect-[63/88] w-full place-items-center rounded-card bg-raised p-4 text-center text-xs text-ink-faint">
                  {noArt ? faceName(slot, card) : null}
                </div>
              )}
            </div>
            <p className="text-xs text-ink-dim">
              {slot.art
                ? `${slot.art.name}, ${slot.art.dpi} DPI, ${slot.art.source}`
                : noArt
                  ? 'No art is chosen'
                  : `${card.set_name} ${card.collector_number}, ${SCRYFALL_DPI} DPI, ${card.artist}`}
            </p>
          </div>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
            <div className="flex flex-wrap items-center gap-4">
              {scryfallOnly ? null : <Segmented label="Source" value={source} options={SOURCES} onChange={setSource} />}
              {extra}
            </div>
            {source === 'scryfall' ? (
              <ScryfallChoices
                card={card}
                slot={slot}
                noArt={noArt}
                onPick={(p) => {
                  onPrinting?.(p)
                  onChoose({ card: p.id, art: null, by_hand: true, not_found: false })
                }}
              />
            ) : (
              <MpcChoices
                card={card}
                slot={slot}
                onPick={(art) => onChoose({ card: slot.card, art, by_hand: true, not_found: false })}
              />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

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
}: {
  label: string
  value: string
  options: string[]
  onChange: (v: string) => void
  every: string
}) {
  // A long list is searched, a short one is a Select.
  const Kind = options.length > 10 ? Combobox : ListChoice
  return (
    <Kind
      label={label}
      className="h-7 w-auto max-w-56 max-md:min-h-11"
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

/** The printings of a card, filtered, one to pick. */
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
  const prints = useQuery({
    queryKey: ['search', q, true],
    enabled: Boolean(card.oracle_id),
    queryFn: () =>
      api<{ cards: CardView[]; total: number }>(`/api/cards/search?${new URLSearchParams({ q, prints: 'true' })}`),
  })
  const [artist, setArtist] = useState('')
  const [frame, setFrame] = useState('')
  const [border, setBorder] = useState('')
  const [effect, setEffect] = useState('')
  const [fullArt, setFullArt] = useState(false)
  const [set, setSet] = useState('')
  const cards = useMemo(() => prints.data?.cards ?? [], [prints.data])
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
          {shown.length} of {prints.data?.total ?? 0}
        </span>
      </div>
      {prints.isError ? (
        <Notice tone="bad">{errorText(prints.error)}</Notice>
      ) : !prints.data ? (
        <Loading size="panel" label="Looking for printings" className="min-h-72" />
      ) : shown.length === 0 ? (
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
    </div>
  )
}

const DPI = [
  { value: '0', label: 'Any' },
  { value: '600', label: '600+' },
  { value: '800', label: '800+' },
  { value: '1200', label: '1200+' },
] as const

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
  const name = faceName(slot, card)
  const token = isToken(card)
  const results = useQuery({
    queryKey: ['mpc', name, token],
    queryFn: () =>
      api<{ cards: MpcCard[]; total: number }>(
        `/api/mpc/search?${new URLSearchParams({ name, token: String(token) })}`,
      ),
  })
  const [minDpi, setMinDpi] = useState<(typeof DPI)[number]['value']>('0')
  const [language, setLanguage] = useState('EN')
  const [tag, setTag] = useState('')
  const [contributor, setContributor] = useState('')
  const [text, setText] = useState('')
  const cards = useMemo(() => results.data?.cards ?? [], [results.data])
  const shown = cards
    .filter(
      (c) =>
        c.dpi >= Number(minDpi) &&
        (!language || c.language === language) &&
        (!tag || c.tags.includes(tag)) &&
        (!contributor || c.source === contributor) &&
        (!text || c.name.toLowerCase().includes(text.toLowerCase())),
    )
    .sort((a, b) => b.dpi - a.dpi)
  if (results.isError) return <Notice tone="bad">{errorText(results.error)}</Notice>
  if (!results.data) return <Loading size="panel" label="Looking for art" className="min-h-72" />
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-dim">
        <Segmented label="Minimum DPI" value={minDpi} options={DPI} onChange={setMinDpi} />
        <Pick
          label="Language"
          value={language}
          options={distinct(cards.map((c) => c.language))}
          onChange={setLanguage}
          every="Every language"
        />
        <Pick
          label="Contributor"
          value={contributor}
          options={distinct(cards.map((c) => c.source))}
          onChange={setContributor}
          every="Every contributor"
        />
        <Pick
          label="Tag"
          value={tag}
          options={distinct(cards.flatMap((c) => c.tags))}
          onChange={setTag}
          every="Every tag"
        />
        <Input
          aria-label="Name or artist"
          placeholder="Name or artist"
          className="h-7 w-40 text-xs max-md:min-h-11"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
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
              src={`/img/mpc/${c.id}?w=300`}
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
