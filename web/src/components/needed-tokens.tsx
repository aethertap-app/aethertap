/** The tokens and emblems a deck's cards make: their names beside the statistics, and a window with
 * each as it is printed. */

import { ChevronRight, Coins } from 'lucide-react'
import { useState } from 'react'

import { Section } from '@/components/layout'
import { RulesText } from '@/components/mana'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { fromText, powerText, useNeededTokens } from '@/lib/needed-tokens'

export function NeededTokens({ deckId }: { deckId: number }) {
  const tokens = useNeededTokens(deckId).data ?? []
  const [open, setOpen] = useState(false)
  // Most decks make none, and a list that cannot be read is no reason to say anything on the page.
  if (tokens.length === 0) return null
  return (
    <>
      <Section title="Needed tokens" icon={Coins} count={tokens.length}>
        <ul className="divide-y divide-line">
          {tokens.map(({ card }) => (
            <li key={card.id}>
              <button
                type="button"
                className="flex min-h-10 w-full items-center gap-2.5 px-4 py-1.5 text-left text-sm outline-none hover:bg-raised/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-12"
                onClick={() => setOpen(true)}
              >
                <span className="min-w-0 grow font-medium break-words">{card.name}</span>
                <span className="shrink-0 font-bold tabular-nums">{powerText(card)}</span>
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-faint" />
              </button>
            </li>
          ))}
        </ul>
      </Section>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent icon={Coins} title="Needed tokens" className="sm:max-w-3xl">
          <ul className="grid gap-x-7 gap-y-6 md:grid-cols-2">
            {tokens.map(({ card, from }) => (
              <li key={card.id} className="flex items-start gap-4">
                {card.image ? (
                  <img
                    src={card.image}
                    alt=""
                    loading="lazy"
                    className="aspect-[63/88] w-28 shrink-0 rounded-card bg-raised"
                  />
                ) : (
                  <span className="aspect-[63/88] w-28 shrink-0 rounded-card bg-raised" />
                )}
                <div className="min-w-0 grow">
                  <div className="flex gap-3 text-base font-semibold">
                    <h3 className="min-w-0 grow break-words">{card.name}</h3>
                    <span className="shrink-0 tabular-nums">{powerText(card)}</span>
                  </div>
                  <p className="text-sm text-ink-faint">{card.type_line}</p>
                  {card.oracle_text ? (
                    <RulesText text={card.oracle_text} className="mt-1.5 space-y-1 text-sm text-ink-dim" />
                  ) : null}
                  <p className="mt-2 text-xs text-ink-faint">{fromText(from)}</p>
                </div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  )
}
