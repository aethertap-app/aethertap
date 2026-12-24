import { Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

/** The caption over a table's column. A phone shows the rows alone, so it has no captions. */
export function Head({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <TableHead className={cn('h-9 text-2xs tracking-wide text-ink-faint uppercase max-md:hidden', className)}>
      {children}
    </TableHead>
  )
}

/** One thing to set: its name and what it does on the left, the control on the right. */
export function Row({ title, help, children }: { title: string; help?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-10 gap-y-3 px-4 py-5 md:px-6 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-ink">{title}</h3>
        {help ? <p className="text-xs text-ink-dim">{help}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** The bar a panel ends with: a short note on the left, its actions on the right. */
export function Foot({ note, children }: { note?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line bg-raised/40 px-4 py-3 md:px-6">
      {note ? <span className="mr-auto text-xs text-ink-faint">{note}</span> : null}
      {children}
    </div>
  )
}

/** A dot and a word: something is on, or saved. */
export function State({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-ink">
      <span aria-hidden className={cn('size-2 rounded-full', on ? 'bg-good' : 'bg-line-strong')} />
      {children}
    </span>
  )
}

export interface Thing {
  id: number
  name: string
  /** What stands under each column after the name. */
  dates: string[]
}

/** Things with a name and some dates: passkeys, phones and tablets. A phone shows the dates under
 * the name instead of in columns of their own. */
export function Things({
  columns,
  rows,
  onRemove,
}: {
  columns: string[]
  rows: Thing[]
  onRemove: (id: number) => void
}) {
  return (
    <Table>
      <TableHeader className="max-md:hidden">
        <TableRow className="hover:bg-transparent">
          <Head className="w-full pl-4 md:pl-6">Name</Head>
          {columns.map((column) => (
            <Head key={column} className="px-4">
              {column}
            </Head>
          ))}
          <Head className="pr-3">
            <span className="sr-only">Remove</span>
          </Head>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="h-13">
            <TableCell className="w-full py-1 pl-4 whitespace-normal md:pl-6">
              <span className="block font-medium break-words text-ink">{row.name}</span>
              <span className="block text-2xs text-ink-faint md:hidden">
                {row.dates.map((date, i) => `${columns[i]} ${date}`).join(' · ')}
              </span>
            </TableCell>
            {row.dates.map((date, i) => (
              <TableCell key={columns[i]} className="px-4 py-0 text-ink-faint max-md:hidden">
                {date}
              </TableCell>
            ))}
            <TableCell className="py-0 pr-2 text-right md:pr-3">
              <Button
                size="icon"
                variant="ghost"
                className="text-ink-faint hover:text-bad max-md:size-11"
                aria-label={`Remove ${row.name}`}
                onClick={() => onRemove(row.id)}
              >
                <Trash2 />
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
