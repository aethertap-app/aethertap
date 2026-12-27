import { useMutation, useQuery } from '@tanstack/react-query'
import { Ellipsis, Pencil, Plus, Shield, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Box, Notice, PanelBody } from '@/components/layout'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ROLES, USERS, api, errorText, queryClient, type Role, type User } from '@/lib/api'

/** The instance's roles, for the admin: the server refuses these requests from anyone else. */
export function Roles() {
  const roles = useQuery({ queryKey: ROLES, queryFn: () => api<Role[]>('/api/roles') })
  const users = useQuery({ queryKey: USERS, queryFn: () => api<User[]>('/api/users') })
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<Role | null>(null)
  const [newName, setNewName] = useState('')
  const [deleting, setDeleting] = useState<Role | null>(null)
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ROLES })
  const add = useMutation({
    mutationFn: () => api<Role>('/api/roles', { method: 'POST', body: { name: name.trim() } }),
    onSuccess: () => {
      setName('')
      refresh()
    },
  })
  // A refusal keeps the dialog open, so the name can be corrected; the error shows inside it.
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: number; name: string }) =>
      api<Role>(`/api/roles/${id}`, { method: 'PUT', body: { name } }),
    onSuccess: () => {
      setRenaming(null)
      refresh()
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/api/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null)
      refresh()
      // The server moves the deleted role's users to User: the Users list must say so too.
      void queryClient.invalidateQueries({ queryKey: USERS })
    },
    onError: (error) => {
      setDeleting(null)
      toast.error(errorText(error))
    },
  })
  const people = (id: number) => {
    const count = (users.data ?? []).filter((u) => u.role_id === id).length
    return `${count} ${count === 1 ? 'user' : 'users'}`
  }
  return (
    <Box title="Roles" icon={Shield} count={roles.data?.length}>
      {roles.isError ? (
        <PanelBody>
          <Notice tone="bad">{errorText(roles.error)}</Notice>
        </PanelBody>
      ) : null}
      <ul className="divide-y divide-line">
        {(roles.data ?? []).map((r) => (
          <li key={r.id} className="flex min-h-13 items-center gap-2 py-1.5 pr-4 pl-4 text-sm md:pl-6">
            <span className="min-w-0 grow">
              <span className="block truncate font-medium text-ink">{r.name}</span>
              {users.data ? <span className="block text-2xs text-ink-faint">{people(r.id)}</span> : null}
            </span>
            {/* The two built-in roles keep their names (ids the migration gives them). */}
            {r.id === 1 || r.id === 2 ? null : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="text-ink-faint hover:text-ink max-md:size-11"
                    aria-label={`Rename or delete ${r.name}`}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40">
                  <DropdownMenuItem
                    className="pointer-coarse:min-h-11"
                    onSelect={() => {
                      setRenaming(r)
                      setNewName(r.name)
                      rename.reset()
                    }}
                  >
                    <Pencil />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    className="pointer-coarse:min-h-11"
                    onSelect={() => setDeleting(r)}
                  >
                    <Trash2 />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        ))}
      </ul>
      <div className="space-y-3 border-t border-line bg-raised/40 px-4 py-3 md:px-6">
        <form
          className="flex max-w-sm items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim() && !add.isPending) add.mutate()
          }}
        >
          <Input
            aria-label="New role name"
            className="h-8 max-md:h-11 max-md:text-base"
            autoComplete="off"
            spellCheck={false}
            placeholder="Role name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            className="max-md:h-11"
            disabled={!name.trim()}
            busy={add.isPending}
            busyLabel="Adding"
          >
            <Plus />
            Add
          </Button>
        </form>
        {add.isError ? <Notice tone="bad">{errorText(add.error)}</Notice> : null}
      </div>
      <AlertDialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <AlertDialogContent>
          {/* The form, as the deck windows do: Enter in the name saves it, as the button does. */}
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              // The dialog stays open on a refusal, so the name can be corrected.
              if (renaming && newName.trim() && !rename.isPending)
                rename.mutate({ id: renaming.id, name: newName.trim() })
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Rename {renaming?.name}?</AlertDialogTitle>
              <AlertDialogDescription>Its users keep the role.</AlertDialogDescription>
            </AlertDialogHeader>
            <Input
              aria-label={`New name for the role ${renaming?.name}`}
              className="h-8 max-md:text-base"
              autoComplete="off"
              spellCheck={false}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            {rename.isError ? <Notice tone="bad">{errorText(rename.error)}</Notice> : null}
            <AlertDialogFooter>
              <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
              <Button type="submit">Rename</Button>
            </AlertDialogFooter>
          </form>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Its users become User.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && remove.mutate(deleting.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Box>
  )
}
