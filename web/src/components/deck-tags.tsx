import { useMutation } from '@tanstack/react-query'
import { Check, Plus, Tag, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { api } from '@/lib/api'
import {
  TAG_MAX,
  TAGS_MAX,
  applyToDecks,
  deckTags,
  sameTag,
  useDeckChange,
  useDecks,
  type Deck,
  type DeckSummary,
} from '@/lib/decks'
import { cn } from '@/lib/utils'

const CHIP = 'inline-flex h-7 items-center gap-1.5 rounded border border-line-strong bg-raised px-2.5 text-xs'

/** A tag as the deck list shows it: small, only to read. */
export function TagChip({ tag }: { tag: string }) {
  return (
    <span className="inline-flex h-5 max-w-40 items-center rounded border border-line-strong bg-raised px-1.5 text-2xs text-ink-dim">
      <span className="truncate">{tag}</span>
    </span>
  )
}

/** A deck's tags and the ways to change them: the whole list is saved at every change. `unused` are
 * the tags of the user's other decks that this one does not have. */
function useTags(deck: Deck) {
  const decks = useDecks()
  const change = useDeckChange(
    deck.id,
    (tags: string[]) => api<Deck>(`/api/decks/${deck.id}`, { method: 'PATCH', body: { tags } }),
    (d, tags) => ({ ...d, tags }),
  )
  const has = (tag: string) => deck.tags.some((t) => sameTag(t, tag))
  return {
    unused: deckTags(decks.data ?? []).filter((t) => !has(t)),
    full: deck.tags.length >= TAGS_MAX,
    add: (typed: string) => {
      const tag = typed.trim()
      if (tag && !has(tag) && deck.tags.length < TAGS_MAX) change.mutate([...deck.tags, tag])
    },
    remove: (tag: string) => change.mutate(deck.tags.filter((t) => t !== tag)),
  }
}

/** The deck's own tags, each with the X that takes it off. */
function OwnTags({ tags, remove }: { tags: string[]; remove: (tag: string) => void }) {
  return tags.map((tag) => (
    <span key={tag} className={CHIP}>
      {tag}
      <button
        type="button"
        aria-label={`Remove the tag ${tag}`}
        onClick={() => remove(tag)}
        className="relative text-ink-dim after:absolute after:-inset-2 after:content-[''] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:after:-inset-3.5"
      >
        <X className="size-3" />
      </button>
    </span>
  ))
}

/** The field a new tag is typed in; Enter adds it. */
function TagField({ add, full, className }: { add: (tag: string) => void; full: boolean; className?: string }) {
  const [typed, setTyped] = useState('')
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault()
        add(typed)
        setTyped('')
      }}
    >
      <Input
        aria-label="New tag"
        className="h-8 text-sm max-md:text-base"
        autoComplete="off"
        maxLength={TAG_MAX}
        disabled={full}
        placeholder={full ? `At most ${TAGS_MAX} tags` : 'Type a tag, then Enter'}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
    </form>
  )
}

/** Under the deck's name: its tags, changed in place, and "+ Tag" to add one. */
export function DeckTags({ deck }: { deck: Deck }) {
  const { unused, full, add, remove } = useTags(deck)
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tags">
      <OwnTags tags={deck.tags} remove={remove} />
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Add a tag"
            className="relative inline-flex h-7 items-center gap-1 rounded border border-dashed border-accent px-2.5 text-xs font-medium text-accent-hi after:absolute after:inset-x-0 after:-inset-y-2 after:content-[''] hover:bg-accent/12 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Plus className="size-3" />
            Tag
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={16} className="w-56 p-1.5">
          <TagField add={add} full={full} />
          {unused.length > 0 && !full ? (
            <ul className="mt-1 max-h-56 overflow-y-auto">
              {unused.map((tag) => (
                <li key={tag}>
                  <button
                    type="button"
                    onClick={() => add(tag)}
                    className="flex min-h-8 w-full items-center rounded px-2 text-left text-sm hover:bg-raised focus-visible:bg-raised focus-visible:outline-none pointer-coarse:min-h-11"
                  >
                    <span className="truncate">{tag}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** Tags in the Controls panel: the same tags, in a window. */
export function TagsButton({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  const { unused, full, add, remove } = useTags(deck)
  return (
    <>
      <Button className="w-full" variant="outline" onClick={() => setOpen(true)}>
        <Tag />
        Tags
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent icon={Tag} title="Tags" className="max-w-md">
          <TagField add={add} full={full} />
          {deck.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              <OwnTags tags={deck.tags} remove={remove} />
            </div>
          ) : (
            <p className="text-sm text-ink-faint">No tags yet</p>
          )}
          {unused.length > 0 && !full ? (
            <section className="space-y-2">
              <h3 className="text-xs text-ink-faint">Used on your other decks</h3>
              <div className="flex flex-wrap gap-1.5">
                {unused.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    aria-label={`Add the tag ${tag}`}
                    onClick={() => add(tag)}
                    className={cn(
                      CHIP,
                      'text-ink-dim hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11',
                    )}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}

/** The tags of the decks ticked on the Decks page. A tag goes on or off each of them and leaves their other tags as
 * they are; one that only some wear says on how many. */
export function DecksTagsDialog({
  decks,
  open,
  onOpenChange,
}: {
  decks: DeckSummary[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const all = useDecks()
  const wearing = (tag: string) => decks.filter((d) => d.tags.some((t) => sameTag(t, tag)))
  const change = useMutation({
    mutationFn: ({ tag, on }: { tag: string; on: boolean }) =>
      applyToDecks(on ? decks.filter((d) => !wearing(tag).includes(d)) : wearing(tag), (d) =>
        api(`/api/decks/${d.id}`, {
          method: 'PATCH',
          body: { tags: on ? [...d.tags, tag] : d.tags.filter((t) => !sameTag(t, tag)) },
        }),
      ),
    onSuccess: (failed) => {
      if (failed.length) toast.error(`Not changed: ${failed.join(', ')}`)
    },
  })
  const add = (typed: string) => {
    const tag = typed.trim()
    if (tag && !change.isPending) change.mutate({ tag, on: true })
  }
  const worn = deckTags(decks)
  const full = decks.every((d) => d.tags.length >= TAGS_MAX)
  const addable = deckTags(all.data ?? []).filter((t) => wearing(t).length < decks.length)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent icon={Tag} title="Tags" className="max-w-md">
        <TagField add={add} full={full} />
        {worn.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {worn.map((tag) => {
              const n = wearing(tag).length
              return (
                <span key={tag} className={CHIP}>
                  {tag}
                  {n < decks.length ? (
                    <span className="text-ink-faint">
                      {n} of {decks.length}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove the tag ${tag}`}
                    disabled={change.isPending}
                    onClick={() => change.mutate({ tag, on: false })}
                    className="relative text-ink-dim after:absolute after:-inset-2 after:content-[''] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:after:-inset-3.5"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              )
            })}
          </div>
        ) : (
          <p className="text-sm text-ink-faint">No tags yet</p>
        )}
        {addable.length > 0 && !full ? (
          <section className="space-y-2">
            <h3 className="text-xs text-ink-faint">
              {decks.length === 1 ? 'Used on your other decks' : `Add to all ${decks.length}`}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {addable.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  aria-label={`Add the tag ${tag}`}
                  disabled={change.isPending}
                  onClick={() => add(tag)}
                  className={cn(
                    CHIP,
                    'text-ink-dim hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11',
                  )}
                >
                  {tag}
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** The Tags button beside the formats: every tag with how many decks wear it, found by typing. A
 * deck must wear every tag that is on. */
export function TagFilter({
  decks,
  tags,
  on,
  onChange,
}: {
  decks: DeckSummary[]
  tags: string[]
  on: string[]
  onChange: (on: string[]) => void
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={on.length > 0 ? `Filter by tag, ${on.length} on` : 'Filter by tag'}
          className={cn('max-md:w-full', on.length > 0 && 'border-accent dark:border-accent')}
        >
          <Tag />
          Tags
          {on.length > 0 ? <span className="font-semibold text-highlight">{on.length}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="w-64 p-0 max-md:w-(--radix-popover-trigger-width)">
        <Command>
          <CommandInput placeholder="Find a tag" className="max-md:text-base" />
          <CommandList>
            <CommandEmpty>No such tag</CommandEmpty>
            <CommandGroup>
              {tags.map((tag) => {
                const active = on.includes(tag)
                return (
                  <CommandItem
                    key={tag}
                    value={tag}
                    onSelect={() => onChange(active ? on.filter((t) => t !== tag) : [...on, tag])}
                    className="cursor-pointer gap-2.5 max-md:min-h-11"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-4.5 shrink-0 place-items-center rounded border',
                        active ? 'border-accent bg-accent text-ground' : 'border-ink-faint',
                      )}
                    >
                      {active ? <Check className="size-3.5 text-ground" /> : null}
                    </span>
                    <span className="min-w-0 grow truncate">{tag}</span>
                    {active ? <span className="sr-only">On</span> : null}
                    <span className="text-xs text-ink-faint">
                      {decks.filter((d) => d.tags.some((t) => sameTag(t, tag))).length}
                    </span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** The tags that are on, over the deck list; a tap turns one off. */
export function TagsOn({ on, onChange }: { on: string[]; onChange: (on: string[]) => void }) {
  if (on.length === 0) return null
  return (
    <div
      role="group"
      aria-label="Tags the list is filtered by"
      className="flex flex-wrap items-center gap-1.5 border-b border-line px-4 py-2.5"
    >
      {on.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-label={`Stop filtering by ${tag}`}
          onClick={() => onChange(on.filter((t) => t !== tag))}
          className={cn(
            CHIP,
            'border-accent bg-accent/18 text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11',
          )}
        >
          {tag}
          <X className="size-3" aria-hidden />
        </button>
      ))}
      <Button variant="link" size="xs" className="max-md:min-h-11" onClick={() => onChange([])}>
        Clear
      </Button>
    </div>
  )
}
