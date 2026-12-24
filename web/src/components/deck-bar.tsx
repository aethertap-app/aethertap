import { useMutation } from '@tanstack/react-query'
import { Coins, MoreHorizontal, Pencil, Printer, Scale, Share2, Sparkles, Tag, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Roll } from '@/components/aethertap'
import { CombosDialog } from '@/components/combos-panel'
import { CompareDialog } from '@/components/compare-panel'
import { ShareDialog } from '@/components/deck-image'
import { DecksTagsDialog } from '@/components/deck-tags'
import { MakePrint, RenameDeck } from '@/components/deck-windows'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useGlint } from '@/lib/done'
import { addTokens, applyToDecks, useDeck, type DeckSummary } from '@/lib/decks'

/** The names leave the buttons on a phone, where the icons share one row; a screen reader still reads them. */
const ACTION = 'px-3 max-md:flex-1 pointer-coarse:min-h-11'
const NAME = 'max-md:sr-only'

/** The bar the ticked decks bring: one deck gets the controls its own page has, several only those that make sense
 * on all of them at once. */
export function DeckBar({
  chosen,
  all,
  onAll,
  onDelete,
  onClear,
}: {
  chosen: DeckSummary[]
  /** Whether every deck on the list is ticked. */
  all: boolean
  onAll: () => void
  onDelete: () => void
  onClear: () => void
}) {
  const [tagging, setTagging] = useState(false)
  const one = chosen.length === 1 ? chosen[0] : undefined
  const tags = (
    <Button variant="outline" className={ACTION} onClick={() => setTagging(true)}>
      <Tag />
      <span className={NAME}>Tags</span>
    </Button>
  )
  return (
    <div
      role="toolbar"
      aria-label="Selected decks"
      className="tick-bar fixed bottom-[calc(1.5rem+var(--edge-bottom))] left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-line-strong bg-surface py-2 pr-2 pl-4 shadow-overlay max-md:inset-x-0 max-md:bottom-0 max-md:translate-x-0 max-md:flex-wrap max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:px-3 max-md:pt-2 max-md:pb-[calc(0.5rem+var(--edge-bottom))]"
    >
      <span className="text-sm whitespace-nowrap text-ink-dim max-md:grow max-md:pl-2">
        <span className="font-semibold text-highlight">
          <Roll value={chosen.length} />
        </span>{' '}
        {chosen.length === 1 ? 'deck' : 'decks'} selected
      </span>
      <Button variant="outline" className="px-3 pointer-coarse:min-h-11" onClick={onAll}>
        {all ? 'None' : 'All'}
      </Button>
      <div className="contents max-md:order-last max-md:flex max-md:w-full max-md:gap-2">
        {one ? <OneDeck key={one.id} summary={one} tags={tags} /> : <SeveralDecks decks={chosen} tags={tags} />}
        <Button variant="outline" className={`${ACTION} text-bad hover:text-bad`} onClick={onDelete}>
          <Trash2 />
          <span className={NAME}>Delete</span>
        </Button>
      </div>
      <Button
        size="icon"
        variant="ghost"
        className="text-ink-dim pointer-coarse:size-11"
        aria-label="Clear the selection"
        onClick={onClear}
      >
        <X />
      </Button>
      <DecksTagsDialog decks={chosen} open={tagging} onOpenChange={setTagging} />
    </div>
  )
}

type Window = 'print' | 'share' | 'combos' | 'compare' | 'rename'

function OneDeck({ summary, tags }: { summary: DeckSummary; tags: React.ReactNode }) {
  // The windows need the deck's cards, which the list does not carry.
  const deck = useDeck(summary.id).data
  const [open, setOpen] = useState<Window | null>(null)
  // More glints its star for a moment once its tokens are in.
  const [added, lightAdded] = useGlint()
  const tokens = useMutation({
    mutationFn: () => applyToDecks([summary], (d) => addTokens(d.id)),
    onSuccess: (failed) => {
      if (failed.length) toast.error(`No tokens added to ${summary.name}`)
      else lightAdded()
    },
  })
  const empty = !deck || deck.cards.length === 0
  const windowed = (name: Window) => ({ open: open === name, onOpenChange: (on: boolean) => setOpen(on ? name : null) })
  return (
    <>
      <Button variant="outline" className={ACTION} disabled={empty} onClick={() => setOpen('print')}>
        <Printer />
        <span className={NAME}>Make a print</span>
      </Button>
      {tags}
      <Button variant="outline" className={ACTION} disabled={!deck} onClick={() => setOpen('share')}>
        <Share2 />
        <span className={NAME}>Share</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className={ACTION} aria-label="More">
            {added ? <span aria-hidden className="glint-star size-4" /> : <MoreHorizontal />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="w-52 pointer-coarse:[&_[role^=menuitem]]:min-h-11">
          <DropdownMenuItem disabled={empty} onSelect={() => setOpen('combos')}>
            <Sparkles />
            Combos
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!deck} onSelect={() => setOpen('compare')}>
            <Scale />
            Compare
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!deck} onSelect={() => setOpen('rename')}>
            <Pencil />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem disabled={empty || tokens.isPending} onSelect={() => tokens.mutate()}>
            <Coins />
            Add tokens
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {deck ? (
        <>
          <MakePrint deck={deck} {...windowed('print')} />
          <ShareDialog deck={deck} {...windowed('share')} />
          <CombosDialog deck={deck} {...windowed('combos')} />
          <CompareDialog deck={deck} {...windowed('compare')} />
          <RenameDeck deck={deck} {...windowed('rename')} />
        </>
      ) : null}
    </>
  )
}

function SeveralDecks({ decks, tags }: { decks: DeckSummary[]; tags: React.ReactNode }) {
  const [failed, setFailed] = useState(false)
  const tokens = useMutation({
    mutationFn: () => applyToDecks(decks, (d) => addTokens(d.id)),
    onSuccess: (names) => {
      setFailed(names.length > 0)
      if (names.length) toast.error(`No tokens added to ${names.join(', ')}`)
    },
  })
  return (
    <>
      {tags}
      <Button
        variant="outline"
        className={ACTION}
        busy={tokens.isPending}
        failed={failed}
        busyLabel={<span className={NAME}>Adding</span>}
        doneLabel="Done"
        onClick={() => tokens.mutate()}
      >
        <Coins />
        <span className={NAME}>Add tokens</span>
      </Button>
    </>
  )
}
