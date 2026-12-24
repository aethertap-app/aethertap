import { Eye } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { Loading } from '@/components/aethertap'
import { CardDialog } from '@/components/card-dialog'
import { Box } from '@/components/layout'
import { errorText } from '@/lib/api'
import { agoText } from '@/lib/dates'
import { useOpenCard } from '@/lib/open-card'
import { isNew, markSpoilersSeen, SPOILERS_HREF, useSpoilers, type Spoiler } from '@/lib/spoilers'

/** How many spoilers Home lists; the rest are in Search. */
const SHOWN = 5

/** Home's Spoilers panel: the newest spoilers, those since the last look marked New. */
export function SpoilersPanel() {
  const spoilers = useSpoilers()
  const { open } = useOpenCard()
  // What counted as seen when Home opened: the pills stay for this visit, though the server is told at once.
  const [seenAt, setSeenAt] = useState<string | null | undefined>(undefined)
  const data = spoilers.data
  if (data && seenAt === undefined) setSeenAt(data.seen_at)
  const loaded = data !== undefined
  useEffect(() => {
    if (loaded) void markSpoilersSeen().catch(() => {})
  }, [loaded])
  const fresh = data && seenAt !== undefined ? data.cards.filter((s) => isNew(s, seenAt)).length : 0
  return (
    <Box
      title="Spoilers"
      icon={Eye}
      aside={fresh > 0 ? <span className="text-sm font-semibold text-highlight">{fresh} new</span> : null}
    >
      {spoilers.isError ? (
        <p className="p-4 text-sm text-ink-faint">{errorText(spoilers.error)}</p>
      ) : !data ? (
        <Loading size="panel" label="Finding spoilers" />
      ) : data.cards.length === 0 ? (
        <p className="p-4 text-sm text-ink-faint">Nothing spoiled right now.</p>
      ) : (
        <>
          <ul className="divide-y divide-line border-b border-line">
            {data.cards.slice(0, SHOWN).map((s) => (
              <li key={s.card.id}>
                <SpoilerRow spoiler={s} fresh={isNew(s, seenAt ?? null)} onOpen={() => open(s.card.id)} />
              </li>
            ))}
          </ul>
          <CardDialog cards={data.cards.map((sp) => sp.card)} />
          <Link
            to={SPOILERS_HREF}
            className="flex min-h-11 items-center px-4 text-sm font-medium text-accent-hi outline-none hover:bg-raised/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            All spoilers in Search
          </Link>
        </>
      )}
    </Box>
  )
}

function SpoilerRow({ spoiler: s, fresh, onOpen }: { spoiler: Spoiler; fresh: boolean; onOpen: () => void }) {
  const seen = Number(s.first_seen)
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-11 w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left outline-none hover:bg-raised/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {s.card.image ? (
        <img
          src={s.card.image}
          alt=""
          loading="lazy"
          className="aspect-[63/88] w-10 shrink-0 rounded-[4.75%/3.5%] border border-line-strong object-cover"
        />
      ) : (
        <span
          aria-hidden
          className="aspect-[63/88] w-10 shrink-0 rounded-[4.75%/3.5%] border border-line-strong bg-raised"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{s.card.name}</span>
        <span className="mt-0.5 block truncate text-xs text-ink-dim">{s.card.type_line}</span>
        <span className="mt-0.5 block truncate text-xs text-ink-faint">
          {s.card.set.toUpperCase()}
          {Number.isFinite(seen) ? ` · ${agoText(seen)}` : ''}
        </span>
      </span>
      {fresh ? (
        <span className="shrink-0 rounded-full border border-highlight/55 px-2 py-0.5 text-2xs font-semibold tracking-wide text-highlight uppercase">
          New
        </span>
      ) : null}
    </button>
  )
}
