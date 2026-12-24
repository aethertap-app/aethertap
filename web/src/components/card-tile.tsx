import { CardPicture } from '@/components/flip-card'
import { CardLink } from '@/components/card-preview'
import { Clip } from '@/components/layout'
import type { CardView } from '@/lib/decks'
import { useOpenCard } from '@/lib/open-card'

/** A card as a small tile that opens its preview, with an action below. */
export function CardTile({ card, children }: { card: CardView; children?: React.ReactNode }) {
  const { open } = useOpenCard()
  return (
    <div className="min-w-0">
      <CardPicture
        front={card.image}
        back={card.back_image}
        alt={card.name}
        imgClassName="aspect-[63/88] w-full rounded-[4.75%/3.5%] border border-line-strong bg-raised text-transparent"
        onOpen={() => open(card.id)}
        buttonProps={{ className: 'block w-full cursor-pointer' }}
      />
      {/* Clip cuts the name on a desktop (with the whole of it in a tooltip) and wraps it on a phone. */}
      <div className="mt-1 text-xs text-ink">
        <Clip>
          <CardLink card={card} className="text-xs text-ink hover:underline" />
        </Clip>
      </div>
      {children ? <div className="mt-1 flex flex-wrap items-center gap-1">{children}</div> : null}
    </div>
  )
}
