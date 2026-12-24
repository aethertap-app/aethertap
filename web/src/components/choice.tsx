import { CheckIcon, ChevronDownIcon, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { controlClass } from '@/lib/control'
import { cn } from '@/lib/utils'

export interface ChoiceOption {
  value: string
  label: string
  /** A fainter line under the label, such as a deck's commander. */
  hint?: string
  /** Whether the option cannot be picked. */
  disabled?: boolean
}

// A plain string is its own label.
const listed = (options: Props['options']): ChoiceOption[] =>
  options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o))

// Radix Select reserves the empty string, so "none" travels under a value of its own.
const NONE = '__none__'

interface Props {
  /** What a screen reader calls it. */
  label: string
  value: string
  options: readonly (string | ChoiceOption)[]
  onChange: (value: string) => void
  /** The label for no choice, offered first; the value is then ''. */
  none?: string
  className?: string
}

/** A short list: a Select. */
export function Choice({ label, value, options, onChange, none, className }: Props) {
  return (
    <Select value={value === '' && none ? NONE : value} onValueChange={(v) => onChange(v === NONE ? '' : v)}>
      <SelectTrigger size="sm" aria-label={label} className={cn('h-8 text-xs', className)}>
        <SelectValue placeholder={none} />
      </SelectTrigger>
      <SelectContent>
        {none ? (
          <SelectItem value={NONE} className="text-xs">
            {none}
          </SelectItem>
        ) : null}
        {listed(options).map((o) => (
          <SelectItem key={o.value} value={o.value} disabled={o.disabled} className="text-xs">
            {o.hint === undefined ? (
              o.label
            ) : (
              <span className="grid min-w-0">
                <span className="truncate">{o.label}</span>
                <span className="truncate text-2xs text-ink-faint">{o.hint}</span>
              </span>
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** A long list: a combobox, Popover with Command, searched by label and value. */
export function Combobox({
  label,
  value,
  options,
  onChange,
  none,
  placeholder,
  className,
}: Props & { placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const all = listed(options)
  const chosen = all.find((o) => o.value === value)
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          className={cn(
            'flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-surface px-3 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30',
            chosen ? 'text-ink' : 'text-ink-faint',
            className,
          )}
        >
          <span className="truncate">{chosen?.label ?? (value || none || placeholder)}</span>
          <ChevronDownIcon className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <Command>
          <CommandInput placeholder={placeholder} className="text-xs" />
          <CommandList>
            <CommandEmpty>Nothing matches</CommandEmpty>
            {none ? (
              <CommandItem value={NONE} keywords={[none]} onSelect={() => pick('')} className="text-xs">
                {none}
              </CommandItem>
            ) : null}
            {all.map((o) => (
              <CommandItem
                key={o.value}
                value={o.value}
                keywords={[o.label]}
                disabled={o.disabled}
                onSelect={() => pick(o.value)}
                className="text-xs"
              >
                <span className="min-w-0 grow truncate">{o.label}</span>
                {o.value === value ? <CheckIcon /> : null}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Several of a long list: a button that counts what is chosen, and the list with a tick on each. */
export function MultiPick({
  label,
  icon: Icon,
  values,
  options,
  onChange,
  placeholder,
  className,
}: {
  label: string
  icon: LucideIcon
  values: string[]
  options: readonly string[]
  onChange: (values: string[]) => void
  placeholder: string
  className?: string
}) {
  const [open, setOpen] = useState(false)
  // What is chosen stands first as the list opens, and stays in its place while ticking.
  const [first, setFirst] = useState<string[]>([])
  const all = [...first, ...options.filter((o) => !first.includes(o))]
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setFirst(values)
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className={cn(controlClass(values.length > 0), 'shrink-0', className)}>
          <Icon className="size-3.5" />
          {values.length > 0 ? `${label}, ${values.length}` : label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)] p-0">
        <Command>
          <CommandInput placeholder={placeholder} className="text-xs" />
          <CommandList>
            <CommandEmpty>Nothing matches</CommandEmpty>
            {all.map((o) => {
              const on = values.includes(o)
              return (
                <CommandItem
                  key={o}
                  value={o}
                  // The server takes no more of them.
                  disabled={!on && values.length >= 20}
                  onSelect={() => onChange(on ? values.filter((v) => v !== o) : [...values, o])}
                  className="text-xs pointer-coarse:min-h-11"
                >
                  <span className={cn('min-w-0 grow truncate', on && 'text-accent-hi')}>{o}</span>
                  {on ? <CheckIcon /> : null}
                  {on ? <span className="sr-only">Chosen</span> : null}
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
        {values.length > 0 ? (
          <button
            type="button"
            className="min-h-9 w-full border-t border-line text-xs text-ink-dim hover:text-ink pointer-coarse:min-h-11"
            onClick={() => onChange([])}
          >
            Clear
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
