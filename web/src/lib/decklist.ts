/** Section headers a pasted list may carry, as the server reads them (`decklist.rs`). */
const HEADERS = new Set([
  'commander',
  'commanders',
  'deck',
  'main',
  'mainboard',
  'maindeck',
  'sideboard',
  'side',
  'companion',
  'maybeboard',
  'maybe',
  'considering',
  'tokens',
  'token',
])

/** How many cards a pasted list adds: each line's quantity, or one; headers and comments add none. */
export function countCards(text: string): number {
  let n = 0
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const qty = /^(\d+)x?\s+\S/i.exec(line)
    if (qty) {
      n += Number(qty[1])
      continue
    }
    if (line.startsWith('//') || line.startsWith('#')) continue
    const word = line.replace(/:$/, '').split(/\s+/)[0]!.toLowerCase()
    if (HEADERS.has(word)) continue
    n += 1
  }
  return n
}
