import { useMutation, useQuery } from '@tanstack/react-query'
import { Ellipsis, LockOpen, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { api, errorText, queryClient, type Preset, type Sheet } from '@/lib/api'
import { controlClass } from '@/lib/control'
import { useGlint } from '@/lib/done'
import { PRESETS, copyPresetName, withPageSetup } from '@/lib/presets'
import { Choice } from '@/components/choice'

/** Whether two layouts are the same, so the bar can say a print differs from its preset. Only
 * the page setup is the preset's: the print's art, upscaling and DPI never differ from it. */
function same(a: Sheet, b: Sheet) {
  return JSON.stringify(withPageSetup(b, a)) === JSON.stringify(b)
}

/**
 * The print's preset: pick one and the whole layout changes at once; save the layout over it or
 * as a new one; rename or delete. Edits to the layout stay in the print until saved.
 */
export function PresetBar({
  sheet,
  presetId,
  onApply,
}: {
  sheet: Sheet
  presetId: number | null
  onApply: (preset: Preset) => void
}) {
  const presets = useQuery({ queryKey: PRESETS, queryFn: () => api<Preset[]>('/api/presets') })
  const current = presets.data?.find((p) => p.id === presetId)
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [name, setName] = useState('')
  // The menu's button lights up once a preset is saved or renamed; its name is in the list beside it.
  const [saved, lightSaved] = useGlint()
  const settle = (list: Preset[]) => {
    queryClient.setQueryData(PRESETS, list)
    lightSaved()
  }
  const onError = (error: Error) => toast.error(errorText(error))
  const save = useMutation({
    mutationFn: (p: Preset) => api<Preset[]>(`/api/presets/${p.id}`, { method: 'PUT', body: { name: p.name, sheet } }),
    onSuccess: settle,
    onError,
  })
  const create = useMutation({
    mutationFn: (n: string) => api<Preset[]>('/api/presets', { method: 'POST', body: { name: n, sheet } }),
    onSuccess: (list, n) => {
      settle(list)
      const made = list.find((p) => p.name === n)
      if (made) onApply(made)
    },
    onError,
  })
  const rename = useMutation({
    mutationFn: ({ p, n }: { p: Preset; n: string }) =>
      api<Preset[]>(`/api/presets/${p.id}`, { method: 'PUT', body: { name: n, sheet: p.sheet } }),
    onSuccess: settle,
    onError,
  })
  const remove = useMutation({
    mutationFn: (p: Preset) => api<Preset[]>(`/api/presets/${p.id}`, { method: 'DELETE' }),
    onSuccess: (list, p) => {
      queryClient.setQueryData(PRESETS, list)
      toast.success(`Deleted ${p.name}`)
    },
    onError,
  })
  const changed = current ? !same(current.sheet, sheet) : false
  return (
    <div className="flex items-center gap-2 max-md:flex-wrap">
      <Choice
        label="Preset"
        className="h-7 min-w-0 grow max-md:min-h-11"
        value={current ? String(current.id) : ''}
        options={(presets.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))}
        none={current ? undefined : 'No preset'}
        onChange={(v) => {
          const p = presets.data?.find((x) => String(x.id) === v)
          if (p) onApply(p)
        }}
      />
      {changed && current ? (
        <button type="button" className={controlClass()} onClick={() => onApply(current)}>
          <RotateCcw className="size-3.5" />
          Restore
        </button>
      ) : null}
      {current?.locked ? (
        // A locked preset is never changed: what can be done from it is a new one.
        <button
          type="button"
          className={controlClass()}
          onClick={() => {
            setName('')
            setNaming('new')
          }}
        >
          {saved ? <span aria-hidden className="glint-star size-3.5" /> : <Plus className="size-3.5" />}
          New preset
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Preset actions" className={controlClass()}>
              {saved ? <span aria-hidden className="glint-star size-3.5" /> : <Ellipsis className="size-3.5" />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {current ? (
              <DropdownMenuItem disabled={!changed} onSelect={() => save.mutate(current)}>
                <Save />
                Save to {current.name}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onSelect={() => {
                setName('')
                setNaming('new')
              }}
            >
              <Plus />
              Save as new preset
            </DropdownMenuItem>
            {current ? (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    setName(current.name)
                    setNaming('rename')
                  }}
                >
                  <Pencil />
                  Rename {current.name}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                  <Trash2 />
                  Delete {current.name}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AlertDialog open={naming !== null} onOpenChange={(open) => !open && setNaming(null)}>
        <AlertDialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const n = name.trim()
              if (!n) return
              if (naming === 'new') create.mutate(n)
              else if (current) rename.mutate({ p: current, n })
              setNaming(null)
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{naming === 'new' ? 'Save as new preset' : `Rename ${current?.name}`}</AlertDialogTitle>
              {naming === 'new' ? (
                <AlertDialogDescription>This print's layout, under a name of its own.</AlertDialogDescription>
              ) : null}
            </AlertDialogHeader>
            <Input
              className="my-4"
              aria-label="Preset name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button type="submit" disabled={!name.trim()}>
                {naming === 'new' ? 'Save' : 'Rename'}
              </Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {current?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Prints that use it keep their layout. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => current && remove.mutate(current)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/**
 * Asks before a locked preset's layout can change: the preset itself stays as it is, and a new
 * preset is made from the print's layout, which the print then uses, every setting free.
 */
export function UnlockDialog({
  preset,
  sheet,
  open,
  onOpenChange,
  onApply,
}: {
  preset: Preset
  sheet: Sheet
  open: boolean
  onOpenChange: (open: boolean) => void
  onApply: (preset: Preset) => void
}) {
  const [name, setName] = useState('')
  // The dialog is opened by state, so onOpenChange never runs for it: each time it opens, the name
  // is the preset's name followed by " copy". The state adjusts during the render that sees it open.
  const [shown, setShown] = useState(open)
  if (open !== shown) {
    setShown(open)
    if (open) setName(copyPresetName(preset.name))
  }
  const create = useMutation({
    mutationFn: (n: string) => api<Preset[]>('/api/presets', { method: 'POST', body: { name: n, sheet } }),
    onSuccess: (list, n) => {
      queryClient.setQueryData(PRESETS, list)
      const made = list.find((p) => p.name === n)
      if (made) onApply(made)
      toast.success(`${n} made from ${preset.name}: every setting is free`)
      onOpenChange(false)
    },
    onError: (error: Error) => toast.error(errorText(error)),
  })
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const n = name.trim()
            if (n) create.mutate(n)
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Unlock the layout?</AlertDialogTitle>
            <AlertDialogDescription>
              {preset.name} is the built-in layout and stays as it is. To change the page and guides, this print moves
              to a new preset made from it, with every setting free.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            className="my-4"
            aria-label="New preset name"
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Keep {preset.name}</AlertDialogCancel>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              <LockOpen />
              Make the new preset
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
