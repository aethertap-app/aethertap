/** Magic news from the feeds the admin chose: the calls, and the small rules the panel and the story
 * window share. The server reads the feeds and turns every story into markdown; no outlet's own code
 * ever reaches this browser. */

import { useMutation, useQueries, useQuery } from '@tanstack/react-query'

import { api, queryClient } from '@/lib/api'
import type { CardView } from '@/lib/decks'

export interface StorySummary {
  id: number
  feed_id: number
  feed: string
  title: string
  author: string | null
  published_at: number
  excerpt: string
  picture: string | null
  satire: boolean
}

export interface Story extends StorySummary {
  url: string
  /** Markdown, with the server's own marks: `#card:` links, and `cards` and `deck` blocks. */
  body: string
  /** False when the feed sends only a line or two, the story itself being on the outlet's page. */
  full: boolean
}

export interface News {
  feeds: { id: number; name: string }[]
  stories: StorySummary[]
  read_at: number | null
  /** The feeds are being read behind this answer. */
  reading: boolean
  /** The feeds whose last read failed, by name. */
  failed: string[]
}

export interface Feed {
  id: number
  name: string
  url: string
  enabled: boolean
  stories: number
  full: boolean
  read_at: number | null
  error: string | null
}

export const NEWS = ['news'] as const
export const FEEDS = ['feeds'] as const

/** The stories kept, asked for again while the server reads the feeds behind them. */
export function useNews() {
  return useQuery({
    queryKey: NEWS,
    queryFn: () => api<News>('/api/news'),
    refetchInterval: (query) => (query.state.data?.reading ? 2000 : false),
  })
}

export function useStory(id: number | null) {
  return useQuery({
    queryKey: ['story', id],
    queryFn: () => api<Story>(`/api/news/${id}`),
    enabled: id !== null,
  })
}

export function useFeeds() {
  return useQuery({ queryKey: FEEDS, queryFn: () => api<Feed[]>('/api/feeds') })
}

/** A change to the feeds changes the news too. */
function changed() {
  void queryClient.invalidateQueries({ queryKey: FEEDS })
  void queryClient.invalidateQueries({ queryKey: NEWS })
}

export const useAddFeed = () =>
  useMutation({
    mutationFn: (url: string) => api<Feed>('/api/feeds', { method: 'POST', body: { url } }),
    onSuccess: changed,
  })

export const useSwitchFeed = () =>
  useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      api<Feed>(`/api/feeds/${id}`, { method: 'PATCH', body: { enabled } }),
    onSettled: changed,
  })

export const useRemoveFeed = () =>
  useMutation({
    mutationFn: (id: number) => api<void>(`/api/feeds/${id}`, { method: 'DELETE' }),
    onSettled: changed,
  })

/** Magic sites whose feeds work, offered by name in Settings. */
export const KNOWN_FEEDS = [
  { name: 'EDHREC', url: 'https://edhrec.com/articles/feed' },
  { name: 'MTGGoldfish', url: 'https://www.mtggoldfish.com/feed' },
  { name: 'Star City Games', url: 'https://articles.starcitygames.com/feed/' },
  { name: "Commander's Herald", url: 'https://commandersherald.com/feed/' },
  { name: 'Card Kingdom', url: 'https://blog.cardkingdom.com/feed/' },
] as const

/** The card a story's link names, or nothing when it is an ordinary link. */
export function linkedCard(href: string | undefined): string | null {
  if (!href?.startsWith('#card:')) return null
  try {
    return decodeURIComponent(href.slice('#card:'.length))
  } catch {
    return null
  }
}

/** The card a card site's page address names, or nothing when it is no card page: Scryfall,
 * Card Kingdom and EDHREC each end a card page with the card's slug, read here as the name with
 * its words split on the dashes. Every other address, these sites' own included, is nothing. */
export function cardSiteName(href: string | null | undefined): string | null {
  if (href === null || href === undefined) return null
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const parts = url.pathname.split('/').filter((part) => part.length > 0)
  const slug =
    host === 'scryfall.com' && parts[0] === 'card' && parts.length === 4
      ? parts[3]
      : host === 'cardkingdom.com' && parts[0] === 'mtg' && parts.length === 3
        ? parts[2]
        : host === 'edhrec.com' && parts[0] === 'cards' && parts.length === 2
          ? parts[1]
          : null
  if (slug === null || slug === undefined || slug.length === 0) return null
  return slug.replaceAll('-', ' ')
}

/** The lines of every block of this kind in a story's markdown. */
function blocks(body: string, kind: string): string[] {
  return [...body.matchAll(new RegExp(`^(\`{3,})${kind}[ \\t]*\\n([\\s\\S]*?)^\\1[ \\t]*$`, 'gm'))].map(
    (m) => m[2] ?? '',
  )
}

/** Every card a story links or pictures, once each. Links to a card site's card page name their
 * card in their address, so those go into the searches too. */
export function storyCards(body: string): string[] {
  const names = [...body.matchAll(/\]\((#card:[^)\s]+)\)/g)].map((m) => linkedCard(m[1]))
  names.push(...[...body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => cardSiteName(m[1])))
  for (const block of blocks(body, 'cards')) names.push(...block.split('\n'))
  const seen = new Map<string, string>()
  for (const name of names) {
    const clean = name?.trim()
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean)
  }
  return [...seen.values()]
}

/** Aethertap's card search takes at most 500 characters, so a long story's cards take a few. */
const QUERY_MAX = 480

/** Searches that find these cards by their exact names, as few as fit. */
export function cardQueries(names: string[]): string[] {
  const queries: string[] = []
  let parts: string[] = []
  let length = 0
  for (const name of names) {
    const part = `!"${name.replaceAll('"', '')}"`
    if (parts.length > 0 && length + part.length + 4 > QUERY_MAX) {
      queries.push(parts.join(' or '))
      parts = []
      length = 0
    }
    parts.push(part)
    length += part.length + 4
  }
  if (parts.length > 0) queries.push(parts.join(' or '))
  return queries
}

/** Whether a card is still being looked up: one of the searches not answered yet asks for it. */
export function isWaiting(name: string, pending: string[]): boolean {
  const asked = `!"${name.trim().replaceAll('"', '')}"`.toLowerCase()
  return pending.some((q) => q.toLowerCase().includes(asked))
}

/** The cards a story names, by lowercase name, as each search answers, and the searches still out. A
 * card that is not found, or whose search failed, is in neither: the story shows its name as plain text. */
export function useStoryCards(body: string | undefined) {
  const queries = cardQueries(storyCards(body ?? ''))
  return useQueries({
    queries: queries.map((q) => ({
      queryKey: ['story-cards', q],
      staleTime: Infinity,
      queryFn: () => api<{ cards: CardView[] }>(`/api/cards/search?${new URLSearchParams({ q })}`),
    })),
    combine: (results) => ({
      cards: Object.fromEntries(
        results.flatMap((r) => (r.data?.cards ?? []).map((card) => [card.name.toLowerCase(), card] as const)),
      ) as Record<string, CardView>,
      pending: queries.filter((_, i) => results[i]?.isLoading),
    }),
  })
}

/** A `deck` block: its first line is the deck's name, the rest a list Import reads. */
export function readDeckBlock(text: string): { name: string; list: string } {
  const [name = '', ...rest] = text.split('\n')
  return { name: name.trim(), list: rest.join('\n').trim() }
}
