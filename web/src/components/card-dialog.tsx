import { useQuery } from '@tanstack/react-query'
import { Eye } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { Loading, Spinner } from '@/components/aethertap'
import { Notice, Tip } from '@/components/layout'
import { CardPicture } from '@/components/flip-card'
import { ManaCost, RulesText } from '@/components/mana'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { api, errorText } from '@/lib/api'
import { BOARDS, type CardView } from '@/lib/decks'
import { scrollToDialogTop, useCardDialog, useOpenCard } from '@/lib/open-card'
import { searchHref, typePieces } from '@/lib/type-line'
import { cn } from '@/lib/utils'

interface SearchPage {
  cards: CardView[]
  total: number
  has_more: boolean
}

interface Usage {
  decks: { deck_id: number; name: string; board: string; quantity: number }[]
  prints: { print_id: number; name: string; copies: number }[]
}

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
  'historic',
  'timeless',
  'premodern',
] as const

/** A format's chip: its words, its colours and its dot's. */
const LEGALITY: Record<string, { label: string; tone: string; dot: string }> = {
  legal: { label: 'Legal', tone: 'border-good/45 bg-good/12 text-ink', dot: 'bg-good' },
  banned: { label: 'Banned', tone: 'border-bad/45 bg-bad/12 text-ink', dot: 'bg-bad' },
  restricted: { label: 'Restricted', tone: 'border-wait/45 bg-wait/12 text-ink', dot: 'bg-wait' },
  not_legal: { label: 'Not legal', tone: 'border-line text-ink-faint', dot: 'bg-line-strong' },
}

const PRICES = [
  { key: 'usd', label: 'USD', sign: '$' },
  { key: 'usd_foil', label: 'USD foil', sign: '$' },
  { key: 'usd_etched', label: 'USD etched', sign: '$' },
  { key: 'eur', label: 'EUR', sign: '€' },
  { key: 'eur_foil', label: 'EUR foil', sign: '€' },
  { key: 'tix', label: 'MTGO', sign: '' },
] as const

/** An image at its large size, for the big view: Scryfall's large, or a wider MPC Autofill scan. */
const large = (src: string | null) =>
  src?.replace('/img/scryfall/normal/', '/img/scryfall/large/').replace(/^(\/img\/mpc\/[^?]+)\?w=\d+$/, '$1?w=900') ??
  null

/** Words in the preview that open Search with a query for them. */
function Find({ query, children }: { query: string; children: React.ReactNode }) {
  return (
    <Link to={searchHref(query)} className="hover:text-accent hover:underline">
      {children}
    </Link>
  )
}

/** A quoted value for Scryfall's syntax. */
const quoted = (s: string) => `"${s.replace(/"/g, '')}"`

const HEADING = 'text-2xs font-medium tracking-wide text-ink-faint uppercase'

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h4 className={HEADING}>{title}</h4>
      {children}
    </section>
  )
}

/** One figure of the strip under the rules text. */
function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-0.5 pr-8 not-first:border-l not-first:border-line not-first:pl-5">
      <dt className={HEADING}>{label}</dt>
      <dd className="text-xl font-semibold text-highlight">{children}</dd>
    </div>
  )
}

const CHIP =
  'flex h-7 items-center rounded-md border border-line px-2.5 text-sm text-ink-dim transition-colors hover:border-accent/60 hover:text-accent-hi'

/** Power and toughness, or loyalty, beside the type line. */
function Stat({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex h-6 items-center rounded-md border border-line-strong px-2 font-mono text-sm text-ink">
      {children}
    </span>
  )
}

/** One deck or print the card is in. */
function UsedIn({ to, name, children }: { to: string; name: string; children: React.ReactNode }) {
  return (
    <li className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2 text-sm">
      <Link to={to} className="min-w-0 truncate text-accent-hi hover:underline">
        {name}
      </Link>
      <span className="shrink-0 text-ink-dim">{children}</span>
    </li>
  )
}

const Count = ({ n }: { n: number }) => <span className="font-semibold text-highlight">{n}</span>

/** Brings the printing the card was opened on into the strip's view, once, as the strip appears. */
function centre(el: HTMLElement | null) {
  const strip = el?.closest('[data-slot="scroll-area-viewport"]')
  if (!el || !strip) return
  const [a, b] = [el.getBoundingClientRect(), strip.getBoundingClientRect()]
  strip.scrollLeft += a.left + a.width / 2 - (b.left + b.width / 2)
}

const CORNERS = 'rounded-[4.75%/3.5%] border border-line-strong'
const BIG = `aspect-[63/88] w-full object-cover ${CORNERS}`

/** A card large: the printing on show with its prices and the others to pick, then the card itself. */
export function CardDialog({ cards }: { cards: CardView[] }) {
  const { id, close } = useOpenCard()
  // A card two dialogs on the page can show belongs to the first of them, so it opens once.
  const mine = useCardDialog(cards)
  const card = mine(id) ? cards.find((c) => c.id === id) : undefined
  return (
    <Dialog open={Boolean(card)} onOpenChange={(open) => !open && close()}>
      {card ? (
        <DialogContent
          icon={Eye}
          title={card.name}
          className="grow-from h-[92svh] max-h-none w-[96vw] max-w-[96vw] max-md:w-full sm:max-w-[96vw]"
          bodyClassName="p-0"
        >
          <CardDetail key={card.id} card={card} />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

function CardDetail({ card }: { card: CardView }) {
  const [shown, setShown] = useState<CardView>(card)
  // The picture just left stays under the new one until that has loaded and faded in over it.
  const [fade, setFade] = useState<{ from: string; ready: boolean } | null>(null)
  const printings = useQuery({
    queryKey: ['search', `oracleid:${card.oracle_id} include:extras lang:en`, true],
    enabled: Boolean(card.oracle_id),
    queryFn: () =>
      api<SearchPage>(
        `/api/cards/search?${new URLSearchParams({ q: `oracleid:${card.oracle_id} include:extras lang:en`, prints: 'true' })}`,
      ),
  })
  const usage = useQuery({
    queryKey: ['usage', card.oracle_id],
    enabled: Boolean(card.oracle_id),
    queryFn: () => api<Usage>(`/api/cards/${card.oracle_id}/usage`),
  })
  const board = (key: string) => BOARDS.find((b) => b.key === key)?.label ?? key
  const prices = PRICES.filter((p) => shown.prices?.[p.key])
  const pick = (p: CardView) => {
    if (p.id === shown.id) return
    const from = large(shown.image)
    setFade(from && p.image ? { from, ready: false } : null)
    setShown(p)
  }
  const loaded = () => setFade((f) => f && { ...f, ready: true })
  return (
    // On a phone the body scrolls, so the two columns become one page: the printing first, its
    // picture about half a screen, then the card.
    <div className="grid h-full min-h-0 shrink-0 grid-cols-1 max-md:block max-md:h-auto md:grid-cols-[minmax(0,38%)_minmax(0,1fr)]">
      <div className="flex min-h-0 min-w-0 flex-col gap-3.5 border-line bg-raised/20 p-6 pb-4 *:shrink-0 max-md:border-b max-md:px-4 max-md:pt-5 md:overflow-y-auto md:border-r">
        {/* The picture takes the room the rest of the column leaves, whole, whatever that room's shape.
            Its least height is a basis: Chrome 133 measures a box held up by min-height as 0 high. */}
        <div className="[container-type:size] flex grow basis-60 items-center justify-center max-md:h-[50svh] max-md:basis-auto">
          <div className="relative w-[min(100cqw,71.59cqh,42rem)]">
            {fade ? <img src={fade.from} alt="" className={cn('absolute inset-0', BIG)} /> : null}
            <div
              key={shown.id}
              className={cn('transition-opacity duration-200', fade && !fade.ready && 'opacity-0')}
              onLoadCapture={loaded}
              onErrorCapture={loaded}
              onTransitionEnd={() => setFade(null)}
            >
              <CardPicture
                front={large(shown.image)}
                back={large(shown.back_image)}
                alt={shown.name}
                imgClassName={cn(BIG, 'shadow-raised')}
              />
            </div>
          </div>
        </div>
        <div className="space-y-0.5 text-center">
          <p className="text-base">
            <Find query={`e:${shown.set}`}>{shown.set_name}</Find>{' '}
            <span className="ml-1 font-mono text-xs text-ink-faint">
              <span className="uppercase">{shown.set}</span> · #{shown.collector_number}
              {shown.lang === 'en' ? '' : ` · ${shown.lang.toUpperCase()}`}
            </span>
          </p>
          <p className="text-sm text-ink-dim">
            <Find query={`r:${shown.rarity}`}>
              <span className="capitalize">{shown.rarity}</span>
            </Find>
            {' · '}
            <Find query={`a:${quoted(shown.artist)}`}>{shown.artist}</Find>
            {' · '}
            <span className="whitespace-nowrap">{shown.released_at}</span>
          </p>
        </div>
        <div className="flex min-h-6.5 flex-wrap items-center justify-center gap-1.5 text-sm">
          {prices.length ? (
            prices.map((p) => (
              <span key={p.key} className="flex h-6.5 items-center gap-1.5 rounded-full bg-raised px-2.5">
                {p.sign}
                {shown.prices?.[p.key]}
                <span className="text-2xs text-ink-dim">{p.label}</span>
              </span>
            ))
          ) : (
            <span className="text-ink-faint">No prices for this printing</span>
          )}
        </div>
        <section className="space-y-1">
          <h4 className={HEADING}>Printings{printings.data ? ` · ${printings.data.total}` : ''}</h4>
          {printings.isError ? (
            <Notice tone="bad">{errorText(printings.error)}</Notice>
          ) : (
            // shortcut: the first page only (175 printings), enough for all but basic lands.
            <ScrollArea className="-mx-1 h-32">
              <div className="flex w-max gap-2.5 p-1 pt-1.5">
                {printings.data?.cards.map((p) => {
                  const on = p.id === shown.id
                  return (
                    <Tip key={p.id} tapThrough content={`${p.set_name} ${p.collector_number}, ${p.artist}`}>
                      <button
                        type="button"
                        ref={p.id === card.id ? centre : undefined}
                        aria-label={`${p.set_name} ${p.collector_number}, ${p.artist}`}
                        aria-pressed={on}
                        className="group w-15.5 shrink-0 cursor-pointer outline-none"
                        onClick={(e) => {
                          pick(p)
                          // A phone scrolls one long page: go back up so the new picture is seen.
                          scrollToDialogTop(e.currentTarget)
                        }}
                      >
                        <span
                          className={cn(
                            'block overflow-hidden transition group-focus-visible:ring-2 group-focus-visible:ring-ring',
                            CORNERS,
                            on ? 'ring-2 ring-accent' : 'opacity-80 group-hover:opacity-100',
                          )}
                        >
                          {p.image ? (
                            <img src={p.image} alt="" loading="lazy" className="aspect-[63/88] w-full bg-raised" />
                          ) : (
                            <span className="block aspect-[63/88] w-full bg-raised" />
                          )}
                        </span>
                        <span
                          className={cn(
                            'mt-1 block text-center font-mono text-2xs uppercase',
                            on ? 'text-accent-hi' : 'text-ink-faint',
                          )}
                        >
                          {p.set}
                        </span>
                      </button>
                    </Tip>
                  )
                })}
              </div>
              {printings.isLoading ? <Loading size="panel" label="Looking for printings" /> : null}
              <ScrollBar orientation="horizontal" />
            </ScrollArea>
          )}
        </section>
      </div>
      <div className="min-h-0 min-w-0 space-y-5.5 p-6 max-md:px-4 md:overflow-y-auto lg:px-10 lg:py-7">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <h3 className="text-2xl font-semibold tracking-tight max-md:text-xl">{card.name}</h3>
            <ManaCost cost={card.mana_cost} symbolClass="size-6" />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-lg text-ink-dim max-md:text-base">
            <p>
              {typePieces(card.type_line).map((piece, i) =>
                typeof piece === 'string' ? (
                  piece
                ) : (
                  <Find key={i} query={piece.query}>
                    {piece.text}
                  </Find>
                ),
              )}
              {card.flavor_name ? ` · printed as ${card.flavor_name}` : ''}
            </p>
            {card.power !== null ? (
              <Stat>
                {card.power}/{card.toughness}
              </Stat>
            ) : null}
            {card.loyalty !== null ? <Stat>Loyalty {card.loyalty}</Stat> : null}
          </div>
        </div>
        {card.oracle_text ? (
          <RulesText
            text={card.oracle_text}
            className="space-y-3 rounded-lg border border-line bg-raised/45 px-5 py-4 text-lg leading-relaxed text-ink max-md:px-4 max-md:text-base"
            symbolClass="size-5"
          />
        ) : null}
        {card.keywords.length ? (
          <div className="-mt-2 flex flex-wrap gap-1.5">
            {card.keywords.map((k) => (
              <Link key={k} to={searchHref(`kw:${quoted(k.toLowerCase())}`)} className={CHIP}>
                {k}
              </Link>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-y border-line py-3">
          <dl className="flex">
            <Figure label="EDHREC rank">
              {card.edhrec_rank ? (
                `#${card.edhrec_rank.toLocaleString()}`
              ) : (
                <span className="text-ink-faint">Unranked</span>
              )}
            </Figure>
            <Figure label="Printings">{printings.data ? printings.data.total : '...'}</Figure>
          </dl>
          {card.game_changer || card.reserved ? (
            <div className="flex flex-wrap gap-1.5">
              {card.game_changer ? (
                <Link to={searchHref('is:gamechanger')} className={CHIP}>
                  Game Changer
                </Link>
              ) : null}
              {card.reserved ? (
                <Link to={searchHref('is:reserved')} className={CHIP}>
                  Reserved List
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
        <Block title="Legal in">
          <div className="flex flex-wrap gap-1.5">
            {FORMATS.map((f) => {
              const key = card.legalities?.[f] ?? 'not_legal'
              const l = LEGALITY[key] ?? LEGALITY.not_legal!
              return (
                <Tip key={f} tapThrough content={l.label}>
                  <Link
                    to={searchHref(`f:${f}`)}
                    className={cn(
                      'relative flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-sm transition-colors hover:border-accent/60 hover:text-accent-hi',
                      l.tone,
                    )}
                  >
                    <span aria-hidden className={cn('size-1.5 rounded-full', l.dot)} />
                    <span className="capitalize">{f}</span>
                    {/* Held by the chip (relative): loose, it would let the whole window scroll. */}
                    <span className="sr-only">, {l.label}</span>
                  </Link>
                </Tip>
              )
            })}
          </div>
        </Block>
        <Block title="In your decks">
          {usage.isError ? (
            <Notice tone="bad">{errorText(usage.error)}</Notice>
          ) : usage.isLoading ? (
            <Spinner className="size-5 text-ink-dim" />
          ) : !usage.data || usage.data.decks.length + usage.data.prints.length === 0 ? (
            <p className="text-sm text-ink-faint">Not in any deck or print yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {usage.data.decks.map((d) => (
                <UsedIn key={`${d.deck_id}-${d.board}`} to={`/decks/${d.deck_id}`} name={d.name}>
                  <Count n={d.quantity} /> in {board(d.board)}
                </UsedIn>
              ))}
              {usage.data.prints.map((p) => (
                <UsedIn key={`print-${p.print_id}`} to={`/prints/${p.print_id}`} name={p.name}>
                  <Count n={p.copies} /> {p.copies === 1 ? 'copy' : 'copies'} in a print
                </UsedIn>
              ))}
            </ul>
          )}
        </Block>
      </div>
    </div>
  )
}
