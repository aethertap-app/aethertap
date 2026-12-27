/** Section headers a pasted list may carry, as the server reads them (`decklist.rs`). Card
 * types head the main board too. */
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
  'creature',
  'creatures',
  'instant',
  'instants',
  'sorcery',
  'sorceries',
  'artifact',
  'artifacts',
  'enchantment',
  'enchantments',
  'planeswalker',
  'planeswalkers',
  'battle',
  'battles',
  'land',
  'lands',
])

/** Whether the text after a heading word is nothing but a count, as in "(1)": the server reads
 * a line as a heading only when nothing but a count follows its word, so a card whose name
 * begins with a header word is a card. */
function onlyCount(rest: string): boolean {
  const text = rest
    .toLowerCase()
    .replace(/^[[({]*/, '')
    .replace(/[\])}]*$/, '')
    .replace(/x*$/, '')
  return text.length > 0 && /^[0-9]+$/.test(text)
}

/** How many cards a pasted list adds: each line's quantity, or one; headers and comments add none. */
export function countCards(text: string): number {
  let n = 0
  // An Arena export begins with a line that is just "About" and the deck's name line right
  // after it; neither is a card, as the server reads them.
  let afterAbout = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.toLowerCase() === 'about') {
      afterAbout = true
      continue
    }
    if (afterAbout) {
      afterAbout = false
      if (line.split(/\s+/)[0]!.toLowerCase() === 'name') continue
    }
    const qty = /^(\d+)x?\s+\S/i.exec(line)
    if (qty) {
      n += Number(qty[1])
      continue
    }
    if (line.startsWith('//') || line.startsWith('#')) continue
    const words = line.replace(/:$/, '').split(/\s+/)
    const word = words[0]!.toLowerCase()
    if (HEADERS.has(word)) {
      // A heading is the word alone, or with nothing but a count after it.
      const rest = words.slice(1).join(' ')
      if (rest === '' || onlyCount(rest)) continue
    }
    n += 1
  }
  return n
}
