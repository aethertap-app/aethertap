import { useState } from 'react'

import { cn } from '@/lib/utils'

/** Scryfall's file name for a symbol: `{2/W}` is `2W.svg`, `{∞}` is `INFINITY.svg`. */
function symbolFile(symbol: string) {
  const inner = symbol.replace(/[{}]/g, '')
  const named: Record<string, string> = { '∞': 'INFINITY', '½': 'HALF' }
  return `${named[inner] ?? inner.replace(/\//g, '').toUpperCase()}.svg`
}

/** One symbol, drawn with the official Scryfall icon, or as text if the icon cannot load. */
export function ManaSymbol({ symbol, className = 'size-4' }: { symbol: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const text = symbol.replace(/[{}]/g, '')
  if (failed)
    return (
      <span className="inline-flex size-4 items-center justify-center rounded-full border border-line-strong bg-raised font-mono text-2xs leading-none text-ink-dim">
        {text}
      </span>
    )
  return (
    <img
      src={`/img/symbol/${symbolFile(symbol)}`}
      alt={text}
      // An image may shrink to nothing while a table measures its columns; a symbol never does.
      className={cn('max-w-none shrink-0', className)}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}

/** A mana cost as Scryfall writes it, `{2}{W}{U}`, drawn with the official symbols. Split and
 * double faced cards keep their `//`. */
export function ManaCost({ cost, symbolClass }: { cost: string; symbolClass?: string }) {
  if (!cost) return null
  const parts = cost.split(/(\{[^}]+\}|\/\/)/).filter((p) => p.trim())
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5" aria-label={cost}>
      {parts.map((p, i) =>
        p === '//' ? (
          <span key={i} className="px-0.5 text-2xs text-ink-faint">
            //
          </span>
        ) : (
          <ManaSymbol key={i} symbol={p} className={symbolClass} />
        ),
      )}
    </span>
  )
}

/** One line of text drawn inline, every `{...}` part drawn with the official symbol icon. */
export function ManaText({ text, symbolClass = 'size-4' }: { text: string; symbolClass?: string }) {
  return (
    <>
      {text.split(/(\{[^}]+\})/).map((part, i) =>
        /^\{[^}]+\}$/.test(part) ? (
          <span key={i} className="inline-block align-[-0.15em]">
            <ManaSymbol symbol={part} className={symbolClass} />
          </span>
        ) : (
          part
        ),
      )}
    </>
  )
}

/** Rules text, a paragraph per line, its mana and tap symbols drawn as the official icons
 * and its reminder text, the parts in brackets, in italics. */
export function RulesText({
  text,
  className,
  symbolClass = 'size-4',
}: {
  text: string
  className?: string
  symbolClass?: string
}) {
  return (
    <div className={className}>
      {text.split('\n').map((para, i) => (
        <p key={i}>
          {para.split(/(\([^)]*\))/).map((part, j) => (
            <span key={j} className={part.startsWith('(') ? 'text-ink-dim italic' : undefined}>
              <ManaText text={part} symbolClass={symbolClass} />
            </span>
          ))}
        </p>
      ))}
    </div>
  )
}
