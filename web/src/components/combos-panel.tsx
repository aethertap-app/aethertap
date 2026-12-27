import { useMutation } from '@tanstack/react-query'
import { ChevronDown, Plus, RefreshCw, Sparkles } from 'lucide-react'
import { useState } from 'react'

import { Loading } from '@/components/aethertap'
import { CardDialog } from '@/components/card-dialog'
import { CardLink } from '@/components/card-preview'
import { Notice } from '@/components/layout'
import { ManaText } from '@/components/mana'
import { LinkedText } from '@/components/mention-text'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { api, errorText } from '@/lib/api'
import { byName } from '@/lib/cards'
import { findCard } from '@/lib/card-links'
import { stepLines, useCombos, type Combo } from '@/lib/combos'
import { BOARDS, useDeckChange, type CardView, type Deck } from '@/lib/decks'

/** The combos in a deck and one card short, from Commander Spellbook. A full-width button opens a
 * window; combos are fetched only when it opens and refetchable with the refresh button. */
export function CombosPanel({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button className="w-full" variant="outline" onClick={() => setOpen(true)} disabled={deck.cards.length === 0}>
        <Sparkles />
        Combos
      </Button>
      <CombosDialog deck={deck} open={open} onOpenChange={setOpen} />
    </>
  )
}

export function CombosDialog({
  deck,
  open,
  onOpenChange,
}: {
  deck: Deck
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const combos = useCombos(deck.id, open)
  // The deck page's own add-card helper: a pasted line under the picked board's heading, through import.
  const add = useDeckChange(deck.id, ({ name, board }: { name: string; board: string }) =>
    api<Deck>(`/api/decks/${deck.id}/import`, { method: 'POST', body: { text: `${board}\n1 ${name}` } }),
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* On a phone the dialog fills the screen (the base h-svh classes), so the 90vh cap only
          belongs from md up. The header is fixed; only the body below it scrolls. */}
      <DialogContent
        icon={Sparkles}
        title="Combos"
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            busy={combos.isFetching}
            failed={combos.isError}
            busyLabel="Refreshing"
            doneLabel="Refreshed"
            onClick={() => void combos.refetch()}
          >
            <RefreshCw className="size-4" />
            Refresh
          </Button>
        }
        className="w-[95vw] max-w-[90rem] max-md:w-full sm:max-w-[90rem] md:max-h-[90vh]"
      >
        {combos.isError ? (
          <Notice tone="bad">{errorText(combos.error)}</Notice>
        ) : !combos.data ? (
          <Loading size="panel" label="Looking for combos" className="min-h-72" />
        ) : (
          <ComboLists
            included={combos.data.included}
            almost={combos.data.almost}
            cards={combos.data.cards}
            more={combos.data.more}
            onAdd={(name, board) => add.mutateAsync({ name, board })}
            adding={add.isPending}
          />
        )}
        {/* Every combo card opens here, whatever the deck holds: the Decks page has no card window
            of its own, and on the deck page the deck's own window keeps the ones it holds. */}
        {combos.data ? <CardDialog cards={combos.data.cards} /> : null}
      </DialogContent>
    </Dialog>
  )
}

/** Adds a card by name to the board of that label; the importer reads the label as a heading. */
type AddTo = (name: string, board: string) => Promise<unknown>
/** The boards a combo's missing card can go to. */
const ADD_TO = BOARDS.filter((b) => b.key === 'main' || b.key === 'side' || b.key === 'maybe')

/** The two lists. Pure, so a test can render it. */
export function ComboLists({
  included,
  almost,
  cards,
  onAdd,
  adding = false,
  more = false,
}: {
  included: Combo[]
  almost: Combo[]
  /** Every distinct card name used by any combo, as a card view. */
  cards: CardView[]
  onAdd: AddTo
  adding?: boolean
  /** True when the answer holds more combos than the lists show. */
  more?: boolean
}) {
  const cardsByName = byName(cards)
  return (
    <div className="space-y-10">
      <ComboList title="In your deck" combos={included} empty="No combos in your deck yet" cardsByName={cardsByName} />
      <ComboList
        title="One card away"
        combos={almost}
        empty="No combos one card away"
        onAdd={onAdd}
        adding={adding}
        cardsByName={cardsByName}
      />
      {more ? <p className="text-sm text-ink-faint">There are more combos than shown here.</p> : null}
    </div>
  )
}

function ComboList({
  title,
  combos,
  empty,
  onAdd,
  adding = false,
  cardsByName,
}: {
  title: string
  combos: Combo[]
  empty: string
  onAdd?: AddTo
  adding?: boolean
  cardsByName: Record<string, CardView>
}) {
  return (
    <section className="space-y-4">
      <h3 className="text-sm font-semibold tracking-wider text-ink-dim uppercase">
        {title} <span className="text-accent">({combos.length})</span>
      </h3>
      {combos.length === 0 ? (
        <p className="text-sm text-ink-faint">{empty}</p>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          {combos.map((c) => (
            <ComboItem key={c.id} combo={c} onAdd={onAdd} adding={adding} cardsByName={cardsByName} />
          ))}
        </div>
      )}
    </section>
  )
}

/** The button that adds the missing card: it asks the board first. */
function AddMissing({ name, onAdd, adding }: { name: string; onAdd: AddTo; adding: boolean }) {
  // This button's own add, so that it alone says what it did.
  const add = useMutation({ mutationFn: (board: string) => onAdd(name, board) })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={adding}
          busy={add.isPending}
          failed={add.isError}
          busyLabel="Adding"
          doneLabel="Added"
          className="max-md:max-w-full max-md:whitespace-normal"
        >
          <Plus className="size-3" />
          Add {name}
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {ADD_TO.map((b) => (
          <DropdownMenuItem key={b.key} onSelect={() => add.mutate(b.label)}>
            {b.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ComboItem({
  combo,
  onAdd,
  adding,
  cardsByName,
}: {
  combo: Combo
  onAdd?: AddTo
  adding: boolean
  cardsByName: Record<string, CardView>
}) {
  const steps = stepLines(combo.steps)
  return (
    <article className="space-y-4 rounded-lg border border-line bg-raised/30 p-5 text-sm">
      <ul className="flex flex-wrap gap-2">
        {combo.cards.map((name, i) => {
          const missing = combo.missing !== null && name === combo.missing
          const card = findCard(cardsByName, name)
          return (
            <li
              key={`${name}-${i}`}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                missing ? 'border-accent bg-accent/12 text-ink' : 'border-line bg-surface text-ink'
              }`}
            >
              {/* The chip keeps its look; only the name becomes a link. */}
              {card ? (
                <CardLink card={card} className="">
                  {name}
                </CardLink>
              ) : (
                <ManaText text={name} symbolClass="size-3" />
              )}
              {missing ? <span className="ml-1.5 text-2xs tracking-wider text-accent uppercase">missing</span> : null}
            </li>
          )
        })}
      </ul>
      {combo.produces.length > 0 ? (
        <p className="text-sm leading-relaxed text-ink-dim">
          <span className="font-semibold text-ink">Produces:</span>{' '}
          <LinkedText text={combo.produces.join(', ')} cards={cardsByName} />
        </p>
      ) : null}
      {combo.prerequisites ? (
        <p className="text-sm leading-relaxed whitespace-pre-wrap text-ink-faint">
          <span className="font-semibold text-ink">Needs:</span>{' '}
          <LinkedText text={combo.prerequisites} cards={cardsByName} />
        </p>
      ) : null}
      {combo.mana ? (
        <p className="text-sm leading-relaxed text-ink-dim">
          <span className="font-semibold text-ink">Mana:</span> <LinkedText text={combo.mana} cards={cardsByName} />
        </p>
      ) : null}
      {steps.length > 0 ? (
        <div>
          <p className="text-sm font-semibold text-ink">Steps</p>
          <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-ink-dim marker:text-ink-faint">
            {steps.map((s, i) => (
              <li key={i}>
                <LinkedText text={s} cards={cardsByName} />
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {onAdd && combo.missing !== null ? (
        <div className="pt-1">
          <AddMissing name={combo.missing} onAdd={onAdd} adding={adding} />
        </div>
      ) : null}
    </article>
  )
}

// A line number already in the text, so an ordered list does not number it twice.
