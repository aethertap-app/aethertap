import { ApiError, api } from '@/lib/api'
import type { Sheet } from '@/lib/api'
import type { CardView } from '@/lib/decks'
import { faceName, isToken, minDpi, type MpcArt, type Print, type Slot, type Slots } from '@/lib/prints'

export interface MpcScan {
  id: string
  name: string
  dpi: number
  size: number
  language: string
  source: string
  tags: string[]
}

/** The best ranked scans are enough to choose from; fewer answers keep picking quick. */
const LIMIT = 40
/** Names asked for in one request. */
const BATCH = 20
/** MPC Autofill's pause is ten seconds; a little more, then again, a few times. */
const PAUSE_MS = 11_000
const TRIES = 5
/** The contributor a card falls back to when the print's own preferences find nothing for it. */
export const WILLIE_TANNER = 'WillieTanner'

/** A request retried while MPC Autofill asks Aethertap to slow down; none when it keeps failing,
 * so those cards keep what they have. */
async function withPauses<T>(send: () => Promise<T>): Promise<T | null> {
  for (let i = 0; i < TRIES; i++) {
    try {
      return await send()
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 429)) return null
      await new Promise((r) => setTimeout(r, PAUSE_MS))
    }
  }
  return null
}

const byDpi = (scans: MpcScan[]) => [...scans].sort((x, y) => y.dpi - x.dpi)

/**
 * The scans to print for one card, best first: only those in the chosen language, ranked by the
 * number of preferred things a scan carries (a chosen contributor, each chosen tag it has, the
 * text in its name), then by DPI. When tags, contributors or a text are chosen, a scan that
 * matches none is left out. When nothing strict is asked for, every scan in the language comes
 * back by DPI. The first that can be downloaded is used; none leaves the card to print its
 * Scryfall picture.
 */
export function rank(scans: MpcScan[], pref: Sheet['art']): MpcScan[] {
  const inLanguage = pref.language ? scans.filter((s) => s.language === pref.language) : scans
  const text = pref.text.trim().toLowerCase()
  const wanted = pref.tags.length > 0 || pref.contributors.length > 0 || text !== ''
  const score = (s: MpcScan) =>
    (pref.contributors.includes(s.source) ? 1 : 0) +
    s.tags.filter((t) => pref.tags.includes(t)).length +
    (text !== '' && s.name.toLowerCase().includes(text) ? 1 : 0)
  const ranked = [...inLanguage].sort((x, y) => score(y) - score(x) || y.dpi - x.dpi)
  return wanted ? ranked.filter((s) => score(s) > 0) : ranked
}

/** The scans of a fallback search, best first: the chosen language's, then any other, each by DPI. */
export function fallbackRank(scans: MpcScan[], language: string): MpcScan[] {
  return [
    ...byDpi(scans.filter((s) => s.language === language)),
    ...byDpi(scans.filter((s) => s.language !== language)),
  ]
}

/** Scans tried per card before leaving it without art. */
const TRY_SCANS = 6

/** Whether Google Drive gives the scan out; a contributor's private file answers a sign-in page. */
async function available(scan: MpcScan) {
  try {
    const answer = await fetch(`/img/mpc/${scan.id}?w=64`, { credentials: 'same-origin' })
    return answer.ok
  } catch {
    return false
  }
}

async function firstAvailable(scans: MpcScan[]): Promise<MpcScan | null> {
  for (const scan of scans.slice(0, TRY_SCANS)) if (await available(scan)) return scan
  return null
}

const asArt = (s: MpcScan): MpcArt => ({ id: s.id, name: s.name, dpi: s.dpi, source: s.source })

export type ArtOutcome = 'choice' | 'fallback' | 'not_found'
/** Which cards of a print stand out: every one, or those of one outcome. */
export type ArtShown = ArtOutcome | 'all'

/** How many cards of the print ended each way; a Scryfall slot no search has touched counts
 * under `all` alone. */
export function countOutcomes(slots: Slots, sheet: Sheet) {
  const counts: Record<ArtShown, number> = { all: 0, choice: 0, fallback: 0, not_found: 0 }
  for (const slot of slots) {
    if (!slot) continue
    counts.all += 1
    const outcome = artOutcome(slot, sheet)
    if (outcome !== null) counts[outcome] += 1
  }
  return counts
}

/**
 * What a slot's art looks like to the print's preferences: `not_found` when the last search found
 * nothing for the card, `fallback` when the art is the fallback contributor's and the card kept it
 * anyway (WillieTanner was not chosen, and either a preference is chosen or the art sits under the
 * minimum DPI), `choice` for any art the preferences would have taken or for a Scryfall printing
 * the user picked by hand, and null for a Scryfall slot no search has touched.
 */
export function artOutcome(slot: Slot, sheet: Sheet): ArtOutcome | null {
  if (slot.not_found) return 'not_found'
  if (slot.art) {
    const chosen = sheet.art.contributors.length > 0 || sheet.art.tags.length > 0 || sheet.art.text.trim() !== ''
    const fallback = slot.art.source === WILLIE_TANNER && !sheet.art.contributors.includes(WILLIE_TANNER)
    return fallback && (chosen || slot.art.dpi < minDpi(sheet)) ? 'fallback' : 'choice'
  }
  return slot.by_hand ? 'choice' : null
}

/** Every slot back to printing its Scryfall picture: the MPC art goes, and nothing was found for
 * any of them. A Scryfall printing picked by hand keeps its card and its by hand. */
export function backToScryfall(slots: Slots): Slots {
  return slots.map((slot) => {
    if (!slot) return slot
    if (slot.art) return { ...slot, art: null, by_hand: false, not_found: false }
    return { ...slot, not_found: false }
  })
}

/** True while some slot has no MPC art, was not picked by hand and no search has been tried for
 * it. */
export function unsearched(slots: Slots): boolean {
  return slots.some((slot) => slot !== null && !slot.art && !slot.by_hand && !slot.not_found)
}

/**
 * Picks art for every card of a print by its preferences, 20 card faces per request, and answers
 * the new slots and how many of them no search could reach. A slot the user picked by hand is not
 * searched and comes back unchanged; when no slot is left to search, no request is made. The
 * first search takes the chosen tags and contributors at the minimum DPI; a card left without a
 * scan is asked once more for the fallback contributor, with no tags and no floor. A card whose
 * search fails keeps what it has and is counted as failed. A card nothing was found for keeps its
 * card and its art, and is flagged when it has no art to keep.
 */
export async function pickArt(
  print: Print,
  sheet: Sheet,
  onProgress: (done: number, total: number, name: string) => void,
): Promise<{ slots: (Slot | null)[]; failed: number }> {
  const pref = sheet.art
  const keyOf = (slot: Slot, card: CardView) => `${faceName(slot, card)}|${isToken(card)}`
  // The faces to search: not the slots the user picked by hand, which keep what they have.
  const faces = new Map<string, { name: string; token: boolean; card: CardView }>()
  for (const slot of print.slots) {
    if (!slot || slot.by_hand) continue
    const card = print.cards[slot.card]
    if (card) faces.set(keyOf(slot, card), { name: faceName(slot, card), token: isToken(card), card })
  }
  /** What each searched face was found: a scan, or nothing found for it. */
  const chosen = new Map<string, MpcArt | null>()
  /** The faces whose search failed: the first or the fallback request answered nothing. */
  const failedFaces = new Set<string>()
  let done = 0
  // Cards and tokens are separate searches; each asks for up to 20 names at once.
  const groups = [false, true].flatMap((token) => {
    const keys = [...faces].filter(([, f]) => f.token === token).map(([k]) => k)
    return Array.from({ length: Math.ceil(keys.length / BATCH) }, (_, i) => ({
      token,
      keys: keys.slice(i * BATCH, (i + 1) * BATCH),
    }))
  })
  for (const group of groups) {
    const names = group.keys.map((k) => faces.get(k)?.name ?? '')
    onProgress(done, faces.size, names[0] ?? '')
    const send = (asked: string[], tags: string[], contributors: string[], min: number | null) =>
      withPauses(() =>
        api<{ results: Record<string, MpcScan[]> }>('/api/mpc/batch', {
          method: 'POST',
          body: { names: asked, token: group.token, limit: LIMIT, tags, contributors, min_dpi: min },
        }),
      )
    const found = await send(names, pref.tags, pref.contributors, minDpi(sheet))
    if (!found) {
      // The request answered nothing: every face of the batch keeps what it has.
      group.keys.forEach((key) => failedFaces.add(key))
    } else {
      const results = found.results
      // One batch can hold the whole print, so progress moves card by card, as each scan is found.
      let ready = done
      const scans = await Promise.all(
        names.map(async (name) => {
          const scan = await firstAvailable(rank(results[name] ?? [], pref))
          onProgress(++ready, faces.size, name)
          return scan
        }),
      )
      // A name with no scan gets one more search, for the fallback contributor alone: no tags, no
      // preferences and no floor. A failed second search leaves those cards as they are, rather
      // than take it for nothing found.
      const empty = names.filter((_, i) => scans[i] === null)
      const extra = empty.length ? await send(empty, [], [WILLIE_TANNER], null) : null
      if (extra) {
        const again = await Promise.all(
          empty.map(async (name) => firstAvailable(fallbackRank(extra.results[name] ?? [], pref.language))),
        )
        let at = 0
        for (let i = 0; i < group.keys.length; i++) {
          const scan = scans[i] === null ? (again[at++] ?? null) : scans[i]
          chosen.set(group.keys[i]!, scan ? asArt(scan) : null)
        }
      } else {
        group.keys.forEach((key, i) => {
          const scan = scans[i]
          if (scan) chosen.set(key, asArt(scan))
          else failedFaces.add(key)
        })
      }
    }
    done += group.keys.length
  }
  onProgress(done, faces.size, '')
  let failed = 0
  const slots = print.slots.map((slot) => {
    if (!slot || slot.by_hand) return slot
    const card = print.cards[slot.card]
    if (!card) return slot
    const key = keyOf(slot, card)
    if (failedFaces.has(key)) {
      failed += 1
      return slot
    }
    const found = chosen.get(key)
    if (found) return { ...slot, art: found, by_hand: false, not_found: false }
    // Nothing was found for this card: it keeps the art it has, and is flagged when it has none.
    return { ...slot, by_hand: false, not_found: slot.art === null }
  })
  return { slots, failed }
}
