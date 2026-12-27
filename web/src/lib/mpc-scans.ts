import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'

import { api } from '@/lib/api'

/** A scan as MPC Autofill's search answers it. */
export interface MpcCard {
  id: string
  name: string
  dpi: number
  language: string
  source: string
  tags: string[]
}

const NO_FILTERS = { dpi: '0', language: 'EN', source: '', tag: '', text: '' }
export type ScanFilter = typeof NO_FILTERS

/** The scans that pass every filter, the sharpest first. */
export function filterScans(cards: MpcCard[], f: ScanFilter) {
  return cards
    .filter(
      (c) =>
        c.dpi >= Number(f.dpi) &&
        (!f.language || c.language === f.language) &&
        (!f.tag || c.tags.includes(f.tag)) &&
        (!f.source || c.source === f.source) &&
        (!f.text || c.name.toLowerCase().includes(f.text.toLowerCase())),
    )
    .sort((a, b) => b.dpi - a.dpi)
}

/** The address of the scans of one card: the name and whether it is a token, and the chosen
 * language, so the server's cut never drops them. */
export function scansUrl(name: string, token: boolean, language: string) {
  const q = new URLSearchParams({ name, token: String(token) })
  if (language) q.set('language', language)
  return `/api/mpc/search?${q}`
}

/** The scans of the same card stay on screen while the next answer is on its way; another card's
 * name loads afresh. */
export function sameCard<T>(name: string) {
  return (previousData: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined): T | undefined =>
    previousQuery?.queryKey[1] === name ? previousData : undefined
}

/** MPC Autofill's scans of a card, with the filters set over them. The chosen language goes with
 * the search; the filter over the scans already shown follows every key. */
export function useScans(name: string, token: boolean) {
  const [filter, setFilter] = useState(NO_FILTERS)
  const language = filter.language
  const results = useQuery({
    queryKey: ['mpc', name, token, language],
    queryFn: () => api<{ cards: MpcCard[]; total: number }>(scansUrl(name, token, language)),
    placeholderData: sameCard<{ cards: MpcCard[]; total: number }>(name),
  })
  const cards = useMemo(() => results.data?.cards ?? [], [results.data])
  const shown = useMemo(() => filterScans(cards, filter), [cards, filter])
  return {
    results,
    cards,
    shown,
    filter,
    set: (change: Partial<ScanFilter>) => setFilter((f) => ({ ...f, ...change })),
    /** How many filters are not as they started. */
    changed: (Object.keys(NO_FILTERS) as (keyof ScanFilter)[]).filter((k) => filter[k] !== NO_FILTERS[k]).length,
  }
}
export type Scans = ReturnType<typeof useScans>
