import text from '../../../ATTRIBUTIONS.md?raw'

/** One thing Aethertap is made with, as the list at the repository's root names it. */
export interface Credit {
  name: string
  url: string
  author: string
  license: string | null
}

/** One `## ` section of the list: what the heading says, the line between it and the table if
 * there is one, and the table's rows. */
export interface CreditGroup {
  title: string
  note: string | null
  credits: Credit[]
}

/** One table row: `[name](url)` in the first column, then who made it, then the licence if the
 * table has one. */
const ROW = /^\|\s*\[([^\]]+)\]\(([^)]+)\)\s*\|(.*)$/

function parse(markdown: string): CreditGroup[] {
  const groups: CreditGroup[] = []
  let current: CreditGroup | null = null
  let notes: string[] = []
  let inTable = false
  const close = () => {
    if (current) current.note = notes.length ? notes.join(' ') : null
  }
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      close()
      current = { title: line.slice(3).trim(), note: null, credits: [] }
      groups.push(current)
      notes = []
      inTable = false
    } else if (current && line.startsWith('|')) {
      inTable = true
      const row = line.match(ROW)
      if (!row) continue
      const [, name = '', url = '', rest = ''] = row
      const cells = rest.split('|').map((cell) => cell.trim())
      if (cells[cells.length - 1] === '') cells.pop()
      current.credits.push({ name, url, author: cells[0] ?? '', license: cells[1] ?? null })
    } else if (current && !inTable && line.trim()) {
      notes.push(line.trim())
    }
  }
  close()
  return groups
}

export const CREDITS: CreditGroup[] = parse(text)
