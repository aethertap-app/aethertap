import { useMutation } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { api, errorText, queryClient } from '@/lib/api'
import { BOARDS, useDeckChange, type Board, type Deck } from '@/lib/decks'
import { PRINTS, type Print } from '@/lib/prints'

/** Makes a print of the boards ticked, laid out with the default preset, and opens it. */
export function MakePrint({
  deck,
  open,
  onOpenChange,
}: {
  deck: Deck
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const [boards, setBoards] = useState<Board[]>(['commander', 'main', 'tokens'])
  const make = useMutation({
    mutationFn: () => api<Print>('/api/prints', { method: 'POST', body: { deck_id: deck.id, boards } }),
    onSuccess: (print) => {
      void queryClient.invalidateQueries({ queryKey: PRINTS })
      navigate(`/prints/${print.id}`)
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const count = (b: Board) => deck.cards.filter((c) => c.board === b).reduce((n, c) => n + c.quantity, 0)
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Make a print of {deck.name}</AlertDialogTitle>
          <AlertDialogDescription>
            Laid out with your default preset; everything can change after.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          {BOARDS.map((b) => (
            <label key={b.key} className="flex items-center justify-between gap-3 text-sm text-ink-dim">
              <span>
                {b.label} <span className="text-xs text-ink-faint">{count(b.key)}</span>
              </span>
              <Switch
                checked={boards.includes(b.key)}
                onCheckedChange={(on) => setBoards((list) => (on ? [...list, b.key] : list.filter((x) => x !== b.key)))}
              />
            </label>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            disabled={boards.length === 0}
            busy={make.isPending}
            busyLabel="Making the print"
            onClick={() => make.mutate()}
          >
            <Printer />
            Make the print
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Asks a deck's new name. */
export function RenameDeck({
  deck,
  open,
  onOpenChange,
}: {
  deck: Deck
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        {/* Mounted with the window, so it always starts from the deck's present name. */}
        <RenameForm deck={deck} onDone={() => onOpenChange(false)} />
      </AlertDialogContent>
    </AlertDialog>
  )
}

function RenameForm({ deck, onDone }: { deck: Deck; onDone: () => void }) {
  const [name, setName] = useState(deck.name)
  const rename = useDeckChange(
    deck.id,
    (n: string) => api<Deck>(`/api/decks/${deck.id}`, { method: 'PATCH', body: { name: n } }),
    (d, n) => ({ ...d, name: n }),
  )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) rename.mutate(name.trim())
        onDone()
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>Rename deck</AlertDialogTitle>
      </AlertDialogHeader>
      <Input className="my-4" aria-label="Deck name" value={name} onChange={(e) => setName(e.target.value)} />
      <AlertDialogFooter>
        <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
        <Button type="submit" disabled={!name.trim()}>
          Rename
        </Button>
      </AlertDialogFooter>
    </form>
  )
}
