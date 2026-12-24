/** How a print's art is found, in a bar over its sheets, and once there is art, how each card ended:
 * a count per outcome that shows only those cards. */

import { useQuery } from '@tanstack/react-query'
import { FileDown, Funnel, ImageIcon, Printer, Search, Undo2, Users } from 'lucide-react'
import { useState } from 'react'

import { Choice, MultiPick } from '@/components/choice'
import { QualityDot } from '@/components/sheet-view'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, type Sheet } from '@/lib/api'
import { backToScryfall, countOutcomes, unsearched, type ArtShown } from '@/lib/art-pick'
import { RESOLUTIONS, minDpi, type Slots } from '@/lib/prints'
import { cn } from '@/lib/utils'

const LANGUAGES = ['EN', 'IT', 'DE', 'FR', 'ES', 'PT', 'JA', 'KO', 'RU', 'ZH']
const OUTCOMES: readonly { value: ArtShown; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'choice', label: 'Your choice' },
  { value: 'fallback', label: 'WillieTanner' },
  { value: 'not_found', label: 'Not found' },
]
const CONTROL = 'h-9 data-[size=sm]:h-9 w-auto shrink-0 max-md:min-h-11'

export interface Finding {
  done: number
  total: number
  name: string
}

/** The button that finds art for every card, also in the footer of a phone. It leads while a
 * card has art no search has touched and steps back after. */
export function FindArt({
  finding,
  slots,
  onFind,
  className,
}: {
  finding: Finding | null
  slots: Slots
  onFind: () => void
  className?: string
}) {
  return (
    <Button
      variant={unsearched(slots) ? 'default' : 'outline'}
      className={className}
      busy={finding !== null}
      busyLabel={finding?.total ? `${Math.min(finding.done + 1, finding.total)} / ${finding.total}` : 'Finding'}
      doneLabel="Found"
      onClick={onFind}
    >
      <Search />
      Find art
    </Button>
  )
}

export function ArtBar({
  sheet,
  slots,
  onChange,
  onSlots,
  finding,
  onFind,
  shown,
  onShow,
}: {
  sheet: Sheet
  slots: Slots
  onChange: (sheet: Sheet) => void
  onSlots: (slots: Slots) => void
  finding: Finding | null
  onFind: () => void
  shown: ArtShown
  onShow: (shown: ArtShown) => void
}) {
  const art = sheet.art
  const set = (change: Partial<Sheet['art']>) => onChange({ ...sheet, art: { ...art, ...change } })
  const lists = useQuery({
    queryKey: ['mpc-lists'],
    staleTime: Infinity,
    queryFn: () => api<{ contributors: string[]; tags: string[] }>('/api/mpc/lists'),
  })
  // The least DPI follows the print's until another one is chosen.
  const least = minDpi(sheet)
  const followed = minDpi({ ...sheet, art: { ...art, min_dpi: null } })
  const steps = [...new Set<number>([...RESOLUTIONS, least, followed])].sort((a, b) => a - b)
  const counts = countOutcomes(slots, sheet)
  const fresh = unsearched(slots)
  const ended = counts.choice + counts.fallback + counts.not_found > 0
  const mpc = slots.some((s) => s?.art)
  const picked = slots.filter((s) => s?.art && s.by_hand).length
  const [asking, setAsking] = useState(false)
  const goBack = () => {
    onSlots(backToScryfall(slots))
    onShow('all')
  }
  return (
    <section
      aria-label="Art"
      className={cn(
        'mb-4 flex flex-col gap-3 rounded-xl border bg-surface p-3 shadow-raised',
        fresh ? 'border-accent' : 'border-line',
      )}
    >
      <div className="flex items-center gap-2 max-md:-mx-3 max-md:overflow-x-auto max-md:px-3 md:flex-wrap">
        <MultiPick
          label="Contributors"
          icon={Users}
          className={CONTROL}
          values={art.contributors}
          options={lists.data?.contributors ?? []}
          placeholder="Find a contributor"
          onChange={(contributors) => set({ contributors })}
        />
        <MultiPick
          label="Tags"
          icon={Funnel}
          className={CONTROL}
          values={art.tags}
          options={lists.data?.tags ?? []}
          placeholder="Find a tag"
          onChange={(tags) => set({ tags })}
        />
        <Choice
          label="Least DPI"
          className={CONTROL}
          value={String(least)}
          options={steps.map((d) => ({ value: String(d), label: `${d} DPI` }))}
          onChange={(v) => set({ min_dpi: Number(v) === followed ? null : Number(v) })}
        />
        <Choice
          label="Language"
          className={CONTROL}
          value={art.language}
          options={LANGUAGES}
          none="Any language"
          onChange={(language) => set({ language })}
        />
        <Input
          aria-label="Name or artist"
          placeholder="Name or artist"
          maxLength={80}
          className="h-9 min-w-36 flex-1 text-xs max-md:min-h-11"
          value={art.text}
          onChange={(e) => set({ text: e.target.value })}
        />
        <FindArt finding={finding} slots={slots} onFind={onFind} className="max-md:hidden md:ml-auto" />
      </div>
      {fresh ? (
        // Over the fields on a phone, where they scroll away sideways.
        <p className="flex gap-2 text-sm text-ink-dim max-md:order-first">
          <ImageIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-hi max-md:hidden" />
          Scryfall has lower quality art. Use the search function to replace it with MPC Autofill proxies. Handpicked
          art is not replaced by a search.
        </p>
      ) : null}
      {ended ? (
        <div className="flex flex-wrap items-center gap-2">
          {OUTCOMES.filter(({ value }) => value === 'all' || counts[value] > 0).map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={shown === value}
              onClick={() => onShow(shown === value ? 'all' : value)}
              className={cn(
                'h-7 rounded-full border px-2.5 text-xs whitespace-nowrap transition-colors max-md:min-h-11 max-md:px-3.5 pointer-coarse:min-h-11',
                shown === value
                  ? 'border-accent/60 bg-accent/14 text-accent-hi'
                  : value === 'not_found'
                    ? 'border-wait/50 bg-wait/8 text-wait'
                    : 'border-line-strong text-ink-dim hover:text-ink',
              )}
            >
              {label} {counts[value]}
            </button>
          ))}
          {mpc || counts.not_found > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-accent-hi max-md:min-h-11 pointer-coarse:min-h-11"
              disabled={finding !== null}
              onClick={() => (picked > 0 ? setAsking(true) : goBack())}
            >
              <Undo2 />
              Back to Scryfall
            </Button>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-dim max-md:ml-0">
            <span className="flex items-center gap-1.5">
              <QualityDot quality="matching" />
              matching quality
            </span>
            <span className="flex items-center gap-1.5">
              <QualityDot quality="lower" />
              lower quality
            </span>
            <span className="flex items-center gap-1.5">
              <FileDown aria-hidden className="size-3" />
              exported
            </span>
            <span className="flex items-center gap-1.5">
              <Printer aria-hidden className="size-3" />
              printed
            </span>
          </div>
        </div>
      ) : null}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Back to Scryfall?</AlertDialogTitle>
            <AlertDialogDescription>
              {picked === 1 ? '1 card with handpicked art goes' : `${picked} cards with handpicked art go`} back too.
              Nothing is kept until you press Save.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={goBack}>Back to Scryfall</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
