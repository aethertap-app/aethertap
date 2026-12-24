import { useNavigate } from 'react-router'
import { ChevronDown, ExternalLink, Import, Play } from 'lucide-react'
import { Children, createContext, useContext, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { MotionMark } from '@/components/aethertap'
import { CardLink, CardWait } from '@/components/card-preview'
import { FromList } from '@/components/create-deck'
import { ManaText } from '@/components/mana'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { findCard } from '@/lib/card-links'
import { countCards } from '@/lib/decklist'
import type { CardView, Deck } from '@/lib/decks'
import { cardSiteName, isWaiting, linkedCard, readDeckBlock } from '@/lib/news'
import { cn } from '@/lib/utils'
import { useOpenCard } from '@/lib/open-card'

type Cards = Record<string, CardView>
type PreNode = { children?: { properties?: { className?: unknown }; children?: { value?: string }[] }[] }
type Rows = { children?: { tagName?: string; children?: { tagName?: string }[] }[] }

/** Tables longer than this start folded, so a price list does not stand between two paragraphs. */
const LONG_TABLE = 8
const YOUTUBE = /^https:\/\/www\.youtube\.com\/watch\?/
const heading = 'pt-3 text-balance font-semibold text-ink'
const cell = 'border-b border-line px-2 py-1.5 text-left align-top'

/** The story's cards found so far, and the searches still out. */
const StoryCards = createContext<{ cards: Cards; pending: string[] }>({ cards: {}, pending: [] })

const mark = (children: ReactNode) =>
  Children.map(children, (child) => (typeof child === 'string' ? <ManaText text={child} /> : child))
const title = (size: string) =>
  function Heading({ children }: { children?: ReactNode }) {
    return <h3 className={cn(heading, size)}>{mark(children)}</h3>
  }
const [big, middle, small] = [title('text-xl'), title('text-lg'), title('text-base')]

/** A link the outlet marked as a card, and a card page on Scryfall, Card Kingdom or EDHREC, open the
 * card window. While the card is looked up its name glows; a marked link whose card is not found stays
 * its words, and a card page whose card is not among the story's stays the ordinary link it is. */
function StoryLink({ href, children }: { href?: string; children?: ReactNode }) {
  const { cards, pending } = useContext(StoryCards)
  const marked = linkedCard(href)
  const name = marked ?? cardSiteName(href)
  const card = name === null ? undefined : findCard(cards, name)
  const waiting = name !== null && !card && isWaiting(name, pending)
  const [waited] = useState(waiting)
  if (card) {
    const link = <CardLink card={card}>{children}</CardLink>
    return waited ? <span className="name-came">{link}</span> : link
  }
  if (marked !== null) return waiting ? <CardWait>{children}</CardWait> : <>{children}</>
  if (!href || !/^https?:/.test(href)) return <>{children}</>
  if (YOUTUBE.test(href)) return <Video href={href} />
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={waiting ? undefined : 'text-accent-hi underline underline-offset-2 hover:text-ink'}
    >
      {waiting ? <CardWait>{children}</CardWait> : children}
    </a>
  )
}

/** How each part of a story is drawn. Made once, so a card that arrives changes its own links and
 * pictures and nothing else: an unfolded list stays open and the other names keep glowing in step. */
const components: Components = {
  a: StoryLink,
  p: ({ children }) => <p>{mark(children)}</p>,
  ul: ({ children }) => <ul className="list-disc space-y-1.5 pl-5 marker:text-ink-faint">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1.5 pl-5 marker:text-ink-faint">{children}</ol>,
  li: ({ children }) => <li>{mark(children)}</li>,
  strong: ({ children }) => <strong className="font-semibold">{mark(children)}</strong>,
  em: ({ children }) => <em>{mark(children)}</em>,
  h1: big,
  h2: big,
  h3: middle,
  h4: middle,
  h5: small,
  h6: small,
  hr: () => <hr className="border-line" />,
  blockquote: ({ children }) => (
    <blockquote className="space-y-3 rounded-lg bg-raised/60 px-5 py-4 text-ink-dim">{children}</blockquote>
  ),
  img: ({ src, alt }) =>
    typeof src === 'string' && src.startsWith('/img/news/') ? <Picture src={src} alt={alt ?? ''} /> : null,
  pre: ({ node, children }) => {
    const code = (node as PreNode | undefined)?.children?.[0]
    const kind = String(code?.properties?.className ?? '')
    const text = code?.children?.[0]?.value ?? ''
    if (kind.includes('language-cards')) return <CardPictures names={text.split('\n')} />
    if (kind.includes('language-deck')) return <StoryDeck text={text} />
    return <pre className="overflow-x-auto rounded-lg bg-raised p-3 font-mono text-xs">{children}</pre>
  },
  table: ({ node, children }) => {
    const rows = (node as Rows | undefined)?.children?.find((c) => c.tagName === 'tbody')?.children
    const count = rows?.filter((r) => r.tagName === 'tr').length ?? 0
    const table = (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    )
    if (count <= LONG_TABLE) return table
    return (
      <details className="group rounded-lg border border-line">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 text-sm font-medium text-accent-hi outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          Table, {count} rows
          <ChevronDown className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="border-t border-line px-2 pb-2">{table}</div>
      </details>
    )
  },
  th: ({ children }) => <th className={cn(cell, 'text-xs font-semibold text-ink-dim')}>{mark(children)}</th>,
  td: ({ children }) => <td className={cell}>{mark(children)}</td>,
}

/**
 * A news story's text, from the markdown the server made of the feed. Cards the outlet marked open in
 * the card window, its decklists can be imported, and its pictures come through Aethertap: any other
 * picture address is dropped, so the browser never asks a third party for one.
 */
export function StoryText({ body, cards, pending = [] }: { body: string; cards: Cards; pending?: string[] }) {
  return (
    <StoryCards value={{ cards, pending }}>
      <div className="space-y-4 text-base leading-relaxed [overflow-wrap:anywhere] text-ink">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
          {body}
        </ReactMarkdown>
      </div>
    </StoryCards>
  )
}

/** A picture of the story; one that cannot be had leaves no broken frame. */
function Picture({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      // A picture of a pixel or two is a tracker, not part of the story.
      onLoad={(e) => e.currentTarget.naturalWidth <= 2 && setFailed(true)}
      className="mx-auto max-h-[70svh] w-auto max-w-full rounded-lg"
    />
  )
}

/** The cards an outlet shows side by side. */
function CardPictures({ names }: { names: string[] }) {
  return (
    <ul className="flex flex-wrap justify-center gap-3">
      {names
        .map((n) => n.trim())
        .filter(Boolean)
        .map((name, i) => (
          <li key={`${name}-${i}`} className="w-44 max-sm:w-[calc(50%-0.375rem)]">
            <CardPicture name={name} />
          </li>
        ))}
    </ul>
  )
}

/** One card of a row: the tapping card over its name until its picture is in; the name alone where the
 * card is not found or its picture cannot be had. */
function CardPicture({ name }: { name: string }) {
  const { cards, pending } = useContext(StoryCards)
  const { open } = useOpenCard()
  const [picture, setPicture] = useState<'coming' | 'in' | 'failed'>('coming')
  const card = findCard(cards, name)
  const waiting = card?.image ? picture === 'coming' : !card && isWaiting(name, pending)
  const frame = 'relative grid aspect-[63/88] w-full place-items-center overflow-hidden rounded-[4.75%/3.5%] bg-raised'
  const inside = (
    <>
      {picture === 'in' ? null : (
        <span className="grid justify-items-center gap-3 p-3 text-center text-sm text-ink-dim">
          {waiting ? <MotionMark motion="loader" className="size-12" /> : null}
          {waiting ? <span className="name-wait">{name}</span> : name}
        </span>
      )}
      {card?.image && picture !== 'failed' ? (
        <img
          src={card.image}
          alt=""
          loading="lazy"
          onLoad={() => setPicture('in')}
          onError={() => setPicture('failed')}
          className={cn(
            'absolute inset-0 size-full object-cover transition-opacity duration-300',
            picture === 'in' ? 'opacity-100' : 'opacity-0',
          )}
        />
      ) : null}
    </>
  )
  if (!card) return <span className={frame}>{inside}</span>
  return (
    <button
      type="button"
      aria-label={`Open ${card.name}`}
      onClick={() => open(card.id)}
      className={cn(
        frame,
        'cursor-pointer transition-transform outline-none hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
      )}
    >
      {inside}
    </button>
  )
}

/** A decklist in a story: its name, its size, the list to unfold, and Import, which opens the app's own
 * import form already filled in. */
function StoryDeck({ text }: { text: string }) {
  const [importing, setImporting] = useState(false)
  const navigate = useNavigate()
  const { name, list } = readDeckBlock(text)
  const count = countCards(list)
  const opened = (deck: Deck) => {
    setImporting(false)
    void navigate(`/decks/${deck.id}`)
  }
  return (
    <div className="rounded-lg border border-line-strong">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <div className="min-w-0 grow basis-40">
          <p className="text-sm font-semibold text-ink">{name || 'Decklist'}</p>
          <p className="text-xs text-ink-dim">
            {count} {count === 1 ? 'card' : 'cards'}
          </p>
        </div>
        <Button variant="outline" className="pointer-coarse:min-h-11" onClick={() => setImporting(true)}>
          <Import />
          Import deck
        </Button>
      </div>
      <details className="group border-t border-line">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-b-lg px-4 text-xs font-medium text-accent-hi outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          The list
          <ChevronDown className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <p className="columns-2 gap-6 px-4 pb-4 text-sm whitespace-pre-line text-ink-dim max-sm:columns-1">{list}</p>
      </details>
      <Dialog open={importing} onOpenChange={setImporting}>
        <DialogContent
          icon={Import}
          title="Import deck"
          className="max-w-lg"
          // The list comes filled in, so no field takes focus: no keyboard over the window on a phone.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement).focus()
          }}
        >
          <FromList
            onDone={opened}
            start={{
              text: list,
              name: name.slice(0, 120),
              format: /^Commander$/m.test(list) ? 'commander' : 'none',
            }}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** A video never plays inside Aethertap, which would load YouTube here; it opens on its own page. */
function Video({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-4 rounded-lg border border-line-strong bg-raised/60 p-4 text-sm outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-primary-foreground">
        <Play className="size-4 fill-current" aria-hidden />
      </span>
      <span className="min-w-0 grow">
        <span className="block font-semibold text-ink">Video</span>
        <span className="block text-xs text-ink-dim">Opens on YouTube</span>
      </span>
      <ExternalLink className="size-4 shrink-0 text-ink-dim" aria-hidden />
    </a>
  )
}
