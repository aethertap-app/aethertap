import { useMutation, useQuery } from '@tanstack/react-query'
import { Copy, Ellipsis, KeyRound, Pencil, Plus, Trash2, Users as UsersIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Choice } from '@/components/choice'
import { Box, Notice, PanelBody } from '@/components/layout'
import { Head } from '@/components/settings/parts'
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
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table'
import { ROLES, USERS, api, errorText, queryClient, useMe, type NewPassword, type Role, type User } from '@/lib/api'
import { isoDate } from '@/lib/dates'
import { nameColour } from '@/lib/players'
import { copyText } from '@/lib/share'

/** The id the migration gives the User role; new users join it by default. */
const USER_ROLE_ID = 2

/** The instance's users, for the admin: the server refuses these requests from anyone else. */
export function Users() {
  const me = useMe()
  const users = useQuery({ queryKey: USERS, queryFn: () => api<User[]>('/api/users') })
  const roles = useQuery({ queryKey: ROLES, queryFn: () => api<Role[]>('/api/roles') })
  const [name, setName] = useState('')
  const [roleId, setRoleId] = useState(String(USER_ROLE_ID))
  const [issued, setIssued] = useState<NewPassword | null>(null)
  const [resetting, setResetting] = useState<User | null>(null)
  const [deleting, setDeleting] = useState<User | null>(null)
  const [renaming, setRenaming] = useState<User | null>(null)
  const [newName, setNewName] = useState('')
  const refresh = () => void queryClient.invalidateQueries({ queryKey: USERS })
  const options = (roles.data ?? []).map((r) => ({ value: String(r.id), label: r.name }))
  const roleName = (id: number) => roles.data?.find((r) => r.id === id)?.name ?? ''
  const add = useMutation({
    mutationFn: () =>
      api<NewPassword>('/api/users', {
        method: 'POST',
        body: { username: name.trim(), role_id: Number(roleId) },
      }),
    onSuccess: (made) => {
      setName('')
      setIssued(made)
      refresh()
    },
  })
  const setRole = useMutation({
    mutationFn: ({ id, role_id }: { id: number; role_id: number }) =>
      api<void>(`/api/users/${id}/role`, { method: 'PUT', body: { role_id } }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorText(error)),
  })
  const [copying, setCopying] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const copy = async (text: string) => {
    setCopying(true)
    const ok = await copyText(text)
    setCopyFailed(!ok)
    setCopying(false)
    if (!ok) toast.error('Copy failed')
  }
  const reset = useMutation({
    mutationFn: (id: number) => api<NewPassword>(`/api/users/${id}/reset`, { method: 'POST' }),
    onSuccess: (made) => {
      setResetting(null)
      setIssued(made)
      refresh()
    },
    onError: (error) => {
      setResetting(null)
      toast.error(errorText(error))
    },
  })
  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/api/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null)
      refresh()
    },
    onError: (error) => {
      setDeleting(null)
      toast.error(errorText(error))
    },
  })
  // A refusal keeps the dialog open, so the name can be corrected; the error shows inside it.
  const rename = useMutation({
    mutationFn: ({ id, username }: { id: number; username: string }) =>
      api<void>(`/api/users/${id}/name`, { method: 'PUT', body: { username } }),
    onSuccess: () => {
      setRenaming(null)
      refresh()
    },
  })
  return (
    <Box title="Users" icon={UsersIcon} count={users.data?.length}>
      {users.isError || roles.isError ? (
        <PanelBody>
          <Notice tone="bad">{errorText(users.error ?? roles.error)}</Notice>
        </PanelBody>
      ) : null}
      <Table>
        <TableHeader className="max-md:hidden">
          <TableRow className="hover:bg-transparent">
            <Head className="w-full pl-4 md:pl-6">Name</Head>
            <Head>Role</Head>
            <Head className="px-4">Added</Head>
            <Head className="pr-3">
              <span className="sr-only">More</span>
            </Head>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(users.data ?? []).map((u) => {
            // The first account and one's own account are read-only here: user 1 is always the
            // Admin, and nobody changes their own account through these routes.
            const you = u.username === me.data?.username
            const fixed = u.id === 1 || you
            return (
              <TableRow key={u.id} className="h-13">
                <TableCell className="w-full max-w-0 py-1 pl-4 md:pl-6">
                  <span className="flex min-w-0 items-center gap-2.5">
                    {/* The colour this user has in Games. */}
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: nameColour(u.username) }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink">{u.username}</span>
                      {you ? <span className="block text-2xs text-ink-faint">You</span> : null}
                      {u.must_change_password ? (
                        <span className="block text-2xs whitespace-normal text-wait">Password not set yet</span>
                      ) : null}
                    </span>
                  </span>
                </TableCell>
                <TableCell className="py-0">
                  {fixed ? (
                    <span className="px-3 text-xs text-ink-dim">{roleName(u.role_id)}</span>
                  ) : (
                    <Choice
                      label={`Role for ${u.username}`}
                      value={String(u.role_id)}
                      options={options}
                      onChange={(v) => v && setRole.mutate({ id: u.id, role_id: Number(v) })}
                      className="w-28 max-md:w-24 max-md:data-[size=sm]:h-11"
                    />
                  )}
                </TableCell>
                <TableCell className="px-4 py-0 text-ink-faint max-md:hidden">{isoDate(u.created_at)}</TableCell>
                <TableCell className="py-0 pr-2 text-right md:pr-3">
                  {fixed ? null : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="text-ink-faint hover:text-ink max-md:size-11"
                          aria-label={`Rename, reset or delete ${u.username}`}
                        >
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-40">
                        <DropdownMenuItem
                          className="pointer-coarse:min-h-11"
                          onSelect={() => {
                            setRenaming(u)
                            setNewName(u.username)
                            rename.reset()
                          }}
                        >
                          <Pencil />
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => setResetting(u)}>
                          <KeyRound />
                          Reset
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          variant="destructive"
                          className="pointer-coarse:min-h-11"
                          onSelect={() => setDeleting(u)}
                        >
                          <Trash2 />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      <div className="space-y-3 border-t border-line bg-raised/40 px-4 py-3 md:px-6">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim() && !add.isPending) add.mutate()
          }}
        >
          <Input
            aria-label="New username"
            className="h-8 w-48 max-md:h-11 max-md:w-full max-md:text-base"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Username"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Choice
            label="Role for the new user"
            value={roleId}
            options={options}
            onChange={setRoleId}
            className="w-28 max-md:flex-1 max-md:data-[size=sm]:h-11"
          />
          <Button
            type="submit"
            size="sm"
            className="max-md:h-11 max-md:flex-1"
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
      <Dialog open={issued !== null} onOpenChange={(open) => !open && setIssued(null)}>
        <DialogContent
          icon={KeyRound}
          title="One-time password"
          description={<>Give {issued?.username} this one-time password. It is shown only once.</>}
        >
          <p className="rounded-md border border-line bg-raised p-3 font-mono text-sm break-all select-all">
            {issued?.one_time_password}
          </p>
          {/* The clipboard API is missing on plain HTTP away from localhost; then the text is the way
           * out of the dialog. */}
          {navigator.clipboard ? null : <p className="text-xs text-ink-faint">Select and copy it</p>}
          <DialogFooter>
            {navigator.clipboard ? (
              <Button
                type="button"
                variant="outline"
                busy={copying}
                failed={copyFailed}
                doneLabel="Copied"
                onClick={() => issued && void copy(issued.one_time_password)}
              >
                <Copy />
                Copy
              </Button>
            ) : null}
            <Button type="button" onClick={() => setIssued(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={resetting !== null} onOpenChange={(open) => !open && setResetting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset {resetting?.username}?</AlertDialogTitle>
            <AlertDialogDescription>
              They are signed out everywhere, their passkeys and two factor are removed, and they get a new one-time
              password.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => resetting && reset.mutate(resetting.id)}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.username}?</AlertDialogTitle>
            <AlertDialogDescription>Their decks, prints and exports are deleted for good.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => deleting && remove.mutate(deleting.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <AlertDialogContent>
          {/* The form, as the deck windows do: Enter in the name saves it, as the button does. */}
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              // The dialog stays open on a refusal, so the name can be corrected.
              if (renaming && newName.trim() && !rename.isPending)
                rename.mutate({ id: renaming.id, username: newName.trim() })
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Rename {renaming?.username}?</AlertDialogTitle>
              <AlertDialogDescription>
                Only the sign-in name changes: their decks, sessions, password, two factor and passkeys stay.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <Input
              aria-label={`New username for ${renaming?.username}`}
              className="h-8 max-md:text-base"
              autoComplete="off"
              autoCapitalize="none"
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
    </Box>
  )
}
