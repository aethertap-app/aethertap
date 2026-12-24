/** Create deck: the one button every page has for it, and its window, where a deck starts empty, from
 * another Aethertap, from a list, or as one of the preconstructed decks. */

import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, ListPlus, Plus, Search } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { useNavigate } from 'react-router'

import { Loading, Mark } from '@/components/aethertap'
import { Notice, Segmented } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { errorText } from '@/lib/api'
import { countCards } from '@/lib/decklist'
import { NEW_FORMATS, importList, useCreateDeck, type Deck, type NewFormat } from '@/lib/decks'
import { KINDS, countKind, findPrecons, useCreatePrecon, usePrecons, type Kind, type Precon } from '@/lib/precons'
import { importCode, inspectCode } from '@/lib/share'
import { cn } from '@/lib/utils'

const WAYS = [
  { value: 'empty', title: 'Empty deck', icon: <Plus aria-hidden className="size-4.5" /> },
  { value: 'code', title: 'Aethertap import', icon: <Mark className="size-6" /> },
  { value: 'list', title: 'Plaintext import', icon: <ListPlus aria-hidden className="size-4.5" /> },
] as const
type Way = (typeof WAYS)[number]['value']

const EVERY = KINDS[KINDS.length - 1]!
/** Precons shown at once; the search reaches the rest. */
const ROWS = 100

const PASTE = '[field-sizing:fixed] min-h-40 font-mono text-xs max-md:text-base'
const TILE =
  'flex min-h-12 items-center gap-3 rounded-lg border border-line-strong bg-popover px-3.5 py-2.5 text-left text-sm font-medium transition-colors hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

const cardsText = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`

/** The button and its window. `brief` is Home's: outlined, and on a phone one short word. */
export function CreateDeck({ className, brief = false }: { className?: string; brief?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant={brief ? 'outline' : 'default'} className={className} onClick={() => setOpen(true)}>
        <Plus />
        <span className={cn(brief && 'max-md:sr-only')}>Create deck</span>
        {brief ? (
          <span aria-hidden className="md:hidden">
            Deck
          </span>
        ) : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          icon={Plus}
          title="Create a deck"
          className="sm:max-w-3xl"
          // The window opens on a choice, not on a field to type in.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.focus()
          }}
        >
          <CreateBody onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** The window's body; closing the window forgets it all. */
function CreateBody({ onDone }: { onDone: () => void }) {
  const [way, setWay] = useState<Way | null>(null)
  const [kind, setKind] = useState<Kind | null>(null)
  const [text, setText] = useState('')
  const navigate = useNavigate()
  const opened = (deck: Deck) => {
    onDone()
    navigate(`/decks/${deck.id}`)
  }
  const searching = !way && !kind && text.trim() !== ''
  return (
    <div className="flex min-h-0 flex-col gap-4">
      {way || kind ? (
        <Button
          type="button"
          variant="link"
          className="h-6 self-start px-0 has-[>svg]:px-0 pointer-coarse:min-h-11"
          onClick={() => {
            setWay(null)
            setKind(null)
            setText('')
          }}
        >
          <ChevronLeft />
          Back
        </Button>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-3">
          {WAYS.map(({ value, title, icon }) => (
            <button key={value} type="button" className={TILE} onClick={() => setWay(value)}>
              <span className="grid size-6 shrink-0 place-items-center text-accent">{icon}</span>
              {title}
            </button>
          ))}
        </div>
      )}
      {way === 'empty' ? <FromNothing onDone={opened} /> : null}
      {way === 'code' ? <FromCode onDone={opened} /> : null}
      {way === 'list' ? <FromList onDone={opened} /> : null}
      {way ? null : (
        <Precons
          kind={kind ?? (searching ? EVERY : null)}
          title={kind?.label ?? 'Precons'}
          text={text}
          onText={setText}
          onKind={setKind}
          onDone={opened}
        />
      )}
    </div>
  )
}

/** The preconstructed decks: the kinds first, then, for a kind pressed or a name typed, the decks. */
function Precons({
  kind,
  title,
  text,
  onText,
  onKind,
  onDone,
}: {
  kind: Kind | null
  title: string
  text: string
  onText: (text: string) => void
  onKind: (kind: Kind) => void
  onDone: (deck: Deck) => void
}) {
  const precons = usePrecons()
  const asked = useDeferredValue(text)
  const all = precons.data ?? []
  const found = kind ? findPrecons(all, kind, asked) : []
  return (
    <>
      <h3 className="text-sm font-semibold">
        {title}
        {kind && precons.data ? <span className="ml-2 text-highlight tabular-nums">{found.length}</span> : null}
      </h3>
      <div className="relative">
        <Search aria-hidden className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint" />
        <Input
          type="search"
          aria-label="Find a precon"
          placeholder="Any precon, by deck or set name"
          className="h-10 pl-9 max-md:h-12 max-md:text-base"
          value={text}
          onChange={(e) => onText(e.target.value)}
        />
      </div>
      {precons.isError ? (
        <Notice tone="bad">{errorText(precons.error)}</Notice>
      ) : !precons.data ? (
        <Loading size="panel" label="Opening the precons" className="min-h-48" />
      ) : kind ? (
        <PreconRows found={found} onDone={onDone} />
      ) : (
        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3">
          {KINDS.map((k) => (
            <button key={k.label} type="button" className={cn(TILE, 'justify-between')} onClick={() => onKind(k)}>
              <span className="min-w-0">{k.label}</span>
              <span className="text-xs font-semibold text-highlight tabular-nums">{countKind(all, k)}</span>
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function PreconRows({ found, onDone }: { found: Precon[]; onDone: (deck: Deck) => void }) {
  const create = useCreatePrecon()
  if (found.length === 0) return <p className="py-6 text-center text-sm text-ink-faint">No precons with this name</p>
  return (
    <div className="max-h-[50svh] overflow-y-auto rounded-lg border border-line max-md:max-h-none">
      <ul className="divide-y divide-line">
        {found.slice(0, ROWS).map((p) => {
          const busy = create.isPending && create.variables === p.file
          return (
            <li key={p.file} className="flex items-center gap-3 px-3.5 py-2">
              <span className="min-w-0 grow">
                <span className="block text-sm font-medium break-words">{p.name}</span>
                <span className="block text-xs text-ink-faint">
                  {p.code}, {p.released}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 pointer-coarse:min-h-11"
                aria-label={`Create ${p.name}`}
                disabled={create.isPending && !busy}
                busy={busy}
                failed={create.isError}
                busyLabel="Creating"
                onClick={() => create.mutate(p.file, { onSuccess: onDone })}
              >
                Create
                <ChevronRight className="opacity-60" />
              </Button>
            </li>
          )
        })}
      </ul>
      {found.length > ROWS ? (
        <p className="border-t border-line px-3.5 py-2.5 text-xs text-ink-faint">
          The newest {ROWS} of {found.length}. Search for the others.
        </p>
      ) : null}
    </div>
  )
}

/** A deck with nothing in it: its name and the format to start with. */
function FromNothing({ onDone }: { onDone: (deck: Deck) => void }) {
  const [name, setName] = useState('')
  const [format, setFormat] = useState<NewFormat>('commander')
  const create = useCreateDeck()
  const ready = name.trim() !== ''
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && !create.isPending)
          create.mutate({ name: name.trim(), ...(format === 'none' ? {} : { format }) }, { onSuccess: onDone })
      }}
    >
      <Field>
        <FieldLabel htmlFor="empty-name" className="text-xs text-ink-dim">
          Deck name
        </FieldLabel>
        <Input
          id="empty-name"
          autoFocus
          autoComplete="off"
          className="max-md:text-base"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <div className="space-y-2">
        <p className="text-xs font-medium text-ink-dim">Format</p>
        <Segmented label="Format" fill value={format} options={NEW_FORMATS} onChange={setFormat} />
      </div>
      <CreateButton disabled={!ready} busy={create.isPending} failed={create.isError} />
    </form>
  )
}

/** The line under the pasted text that says what it holds. */
function Found({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-good">
      <Check className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

/** A share code is read as soon as it is pasted; the deck brings its own name and format. */
function FromCode({ onDone }: { onDone: (deck: Deck) => void }) {
  const [text, setText] = useState('')
  const code = text.trim()
  const read = useQuery({
    queryKey: ['share', 'inspect', code],
    enabled: code !== '',
    retry: false,
    gcTime: 0,
    queryFn: () => inspectCode(code),
  })
  const create = useMutation({ mutationFn: () => importCode(code), onSuccess: onDone })
  const error = read.error ?? create.error
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (read.data && !create.isPending) create.mutate()
      }}
    >
      <Field>
        <FieldLabel htmlFor="import-code" className="text-xs text-ink-dim">
          Share code
        </FieldLabel>
        <Textarea
          id="import-code"
          autoFocus
          spellCheck={false}
          placeholder="AETH1:..."
          className={PASTE}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            create.reset()
          }}
        />
      </Field>
      {read.data ? (
        <Found>
          {read.data.name} by {read.data.author}, {cardsText(read.data.cards)}
        </Found>
      ) : null}
      {error ? <p className="text-sm text-bad">{errorText(error)}</p> : null}
      <CreateButton disabled={!read.data} busy={create.isPending} failed={create.isError} />
    </form>
  )
}

/** A plain list brings neither a name nor a format, so both are asked; a list read from a news story
 * comes with all three filled in, to look over first. */
export function FromList({
  onDone,
  start,
}: {
  onDone: (deck: Deck) => void
  start?: { text: string; name: string; format: NewFormat }
}) {
  const [text, setText] = useState(start?.text ?? '')
  const [name, setName] = useState(start?.name ?? '')
  const [format, setFormat] = useState<NewFormat>(start?.format ?? 'commander')
  const count = countCards(text)
  const create = useMutation({ mutationFn: () => importList(name.trim(), format, text), onSuccess: onDone })
  const ready = count > 0 && name.trim() !== ''
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready && !create.isPending) create.mutate()
      }}
    >
      <Field>
        <FieldLabel htmlFor="import-list" className="text-xs text-ink-dim">
          Deck list
        </FieldLabel>
        <Textarea
          id="import-list"
          autoFocus
          spellCheck={false}
          placeholder={'Commander\n1 Krenko, Mob Boss\n\nDeck\n1x Sol Ring (C19) 221\n31 Mountain'}
          className={PASTE}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      {count ? <Found>Deck list, {cardsText(count)}</Found> : null}
      <Field>
        <FieldLabel htmlFor="import-name" className="text-xs text-ink-dim">
          Deck name
        </FieldLabel>
        <Input
          id="import-name"
          autoComplete="off"
          className="max-md:text-base"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <div className="space-y-2">
        <p className="text-xs font-medium text-ink-dim">Format</p>
        <Segmented label="Format" fill value={format} options={NEW_FORMATS} onChange={setFormat} />
      </div>
      {create.isError ? <p className="text-sm text-bad">{errorText(create.error)}</p> : null}
      <CreateButton disabled={!ready} busy={create.isPending} failed={create.isError} />
    </form>
  )
}

function CreateButton({ disabled, busy, failed }: { disabled: boolean; busy: boolean; failed: boolean }) {
  return (
    <Button
      type="submit"
      className="self-end max-md:w-full"
      disabled={disabled}
      busy={busy}
      failed={failed}
      busyLabel="Creating"
      doneLabel="Created"
    >
      Create deck
    </Button>
  )
}
