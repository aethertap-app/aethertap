import { toBlob } from 'html-to-image'
import {
  Check,
  Circle,
  Copy,
  Crown,
  Download,
  FileText,
  Gem,
  Image as ImageIcon,
  Mountain,
  Send,
  Share2,
  Shield,
  Sparkles,
  Swords,
  Wand2,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Logo, Loading, Wordmark } from '@/components/aethertap'
import { ArtImg } from '@/components/art-img'
import { TwoFaced } from '@/components/flip-card'
import { ManaCost, ManaSymbol } from '@/components/mana'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/api'
import { base64, inApp, native } from '@/lib/app'
import { COLORS, TYPES, deckStats, typeOf, type CardType } from '@/lib/deck-stats'
import { type Deck, type DeckCard } from '@/lib/decks'
import { isoDate } from '@/lib/dates'
import { copyPicture, copyText, useShare } from '@/lib/share'
import { artOf } from '@/lib/art-crop'
import { cn } from '@/lib/utils'

/** The image's size: a 16:9 picture that reads well where it is shared. */
const W = 1920
const H = 1080

const TYPE_ICONS: Record<CardType, LucideIcon> = {
  Creature: Swords,
  Planeswalker: Crown,
  Battle: Shield,
  Instant: Zap,
  Sorcery: Sparkles,
  Artifact: Gem,
  Enchantment: Wand2,
  Land: Mountain,
  Other: Circle,
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-3 text-[13px] font-semibold tracking-[0.12em] text-ink-faint uppercase">{children}</div>
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-raised/50 px-4 py-2">
      <div className="text-[11px] tracking-[0.1em] text-ink-faint uppercase">{label}</div>
      <div className="text-[22px] font-semibold tracking-tight text-ink">{value}</div>
    </div>
  )
}

/** The deck as one picture: commander, statistics and list, in Aethertap's colours. */
export function DeckPicture({ deck, ref }: { deck: Deck; ref?: React.Ref<HTMLDivElement> }) {
  const stats = useMemo(() => deckStats(deck.cards), [deck.cards])
  const commanders = deck.cards.filter((c) => c.board === 'commander')
  const lead = commanders[0]?.card
  const groups = useMemo(() => {
    const main = deck.cards.filter((c) => c.board === 'main')
    const byType = new Map<CardType, DeckCard[]>()
    for (const c of main) byType.set(typeOf(c), [...(byType.get(typeOf(c)) ?? []), c])
    return [...TYPES, 'Other' as const]
      .map((type) => ({
        type,
        cards: (byType.get(type) ?? []).sort(
          (a, b) => a.card.cmc - b.card.cmc || a.card.name.localeCompare(b.card.name),
        ),
      }))
      .filter((g) => g.cards.length)
  }, [deck.cards])
  const peak = Math.max(1, ...stats.curve)
  const colourPeak = Math.max(1, ...COLORS.map((c) => stats.colors[c.key]))
  const typePeak = Math.max(1, ...stats.types.map((t) => t.count))
  return (
    <div
      ref={ref}
      style={{ width: W, height: H }}
      className="relative flex flex-col overflow-hidden bg-ground font-sans text-ink"
    >
      {/* A wash of violet from the corner, so the picture is not one flat colour. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,var(--color-accent)_0%,transparent_55%)] opacity-[0.14]" />
      <header className="relative flex items-center gap-5 px-14 pt-12 pb-8">
        <Logo className="size-16 shrink-0" />
        <div className="min-w-0 grow">
          <div className="truncate text-[56px] leading-none font-semibold tracking-tight">{deck.name}</div>
          <div className="mt-3 flex items-center gap-3 text-[20px] text-ink-dim">
            {deck.format ? (
              <>
                <span className="capitalize">{deck.format}</span>
                <span className="text-ink-faint">/</span>
              </>
            ) : null}
            <span>{stats.played} cards</span>
            {lead ? (
              <>
                <span className="text-ink-faint">/</span>
                <span className="flex items-center gap-1">
                  {lead.color_identity.length ? (
                    lead.color_identity.map((c) => <ManaSymbol key={c} symbol={`{${c}}`} className="size-6" />)
                  ) : (
                    <ManaSymbol symbol="{C}" className="size-6" />
                  )}
                </span>
              </>
            ) : null}
          </div>
        </div>
      </header>
      <div className="relative grid min-h-0 grow grid-cols-[560px_440px_1fr] gap-8 px-14 pb-6">
        {/* The commander: its art large, its name and cost below. */}
        <section className="flex min-h-0 flex-col gap-4">
          {commanders.map(({ card }, i) => (
            <div
              key={card.id}
              className="relative min-h-0 grow overflow-hidden rounded-3xl border border-line bg-surface shadow-raised"
            >
              <ArtImg
                src={(i === 0 ? deck.cover : null) ?? artOf(card.image)}
                className="absolute inset-0 size-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-7 pt-24 pb-6">
                <div className="text-[13px] font-semibold tracking-[0.14em] text-white/70 uppercase">Commander</div>
                <div className="mt-1 flex items-center gap-3">
                  <span className="text-[34px] leading-tight font-semibold tracking-tight text-white">{card.name}</span>
                  <ManaCost cost={card.mana_cost} symbolClass="size-7" />
                </div>
                <div className="mt-1 text-[18px] text-white/80">{card.type_line}</div>
              </div>
            </div>
          ))}
          {commanders.length ? null : (
            <div className="grid grow place-items-center rounded-3xl border border-line bg-surface text-[22px] text-ink-faint">
              No commander
            </div>
          )}
        </section>
        {/* The numbers: curve, colours, types and the facts. */}
        <section className="flex min-h-0 flex-col gap-5 overflow-hidden rounded-3xl border border-line bg-surface/80 p-7 shadow-raised">
          <div>
            <Label>Mana curve</Label>
            <div className="grid h-[110px] grid-cols-8 items-end gap-x-2.5">
              {stats.curve.map((n, i) => (
                <div key={i} className="flex h-full min-w-0 flex-col items-center justify-end gap-1.5">
                  <span className="text-[14px] text-ink-dim">{n || ''}</span>
                  <div
                    className="w-full rounded-md bg-chart"
                    style={{ height: `${(n / peak) * 100}%`, minHeight: n ? 4 : 0, opacity: 0.85 }}
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 grid grid-cols-8 gap-x-2.5 text-center text-[14px] text-ink-faint">
              {stats.curve.map((_, i) => (
                <span key={i}>{i === 7 ? '7+' : i}</span>
              ))}
            </div>
          </div>
          <div>
            <Label>Colours</Label>
            <div className="space-y-1.5">
              {COLORS.filter((c) => stats.colors[c.key]).map((c) => (
                <div key={c.key} className="flex items-center gap-3 text-[15px]">
                  <ManaSymbol symbol={`{${c.key}}`} className="size-5" />
                  <span className="h-2 grow overflow-hidden rounded-full bg-raised">
                    <span
                      className="block h-full rounded-full bg-accent/80"
                      style={{ width: `${(stats.colors[c.key] / colourPeak) * 100}%` }}
                    />
                  </span>
                  <span className="w-8 text-right text-ink-dim">{stats.colors[c.key]}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="min-h-0">
            <Label>Types</Label>
            <div className="space-y-1.5">
              {stats.types.map((t) => {
                const Icon = TYPE_ICONS[t.type]
                return (
                  <div key={t.type} className="flex items-center gap-3 text-[15px]">
                    <Icon className="size-[18px] shrink-0 text-accent" />
                    <span className="w-28 shrink-0 text-ink-dim">{t.type}</span>
                    <span className="h-2 grow overflow-hidden rounded-full bg-raised">
                      <span
                        className="block h-full rounded-full bg-accent/60"
                        style={{ width: `${(t.count / typePeak) * 100}%` }}
                      />
                    </span>
                    <span className="w-8 text-right text-ink-dim">{t.count}</span>
                  </div>
                )
              })}
            </div>
          </div>
          <div className="mt-auto grid shrink-0 grid-cols-2 gap-2">
            <Fact label="Average value" value={stats.averageValue.toFixed(2)} />
            {/* The bracket is a Commander notion: a Standard deck shows none. */}
            {deck.format === 'standard' ? null : <Fact label="Bracket" value={stats.bracket} />}
            <Fact label="Game Changers" value={String(stats.gameChangers.length)} />
            <Fact label="Price" value={stats.price ? `$${stats.price.toFixed(0)}` : '-'} />
          </div>
        </section>
        {/* The list, by type, in columns. */}
        <section className="min-h-0 overflow-hidden rounded-3xl border border-line bg-surface/80 p-7 shadow-raised">
          <div className="columns-3 gap-6 text-[13.5px] leading-[1.45]">
            {groups.map((g) => {
              const Icon = TYPE_ICONS[g.type]
              return (
                <div key={g.type} className="mb-4 break-inside-avoid">
                  <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold tracking-[0.1em] text-accent uppercase">
                    <Icon className="size-3.5 shrink-0" />
                    {g.type}
                    <span className="text-ink-faint">{g.cards.reduce((n, c) => n + c.quantity, 0)}</span>
                  </div>
                  {g.cards.map((c) => (
                    <div key={c.id} className="flex items-center gap-1.5">
                      <span className="w-3.5 shrink-0 text-center text-ink-faint">{c.quantity}</span>
                      <span className="min-w-0 grow truncate text-ink">{c.card.name}</span>
                      {/* The list is a static picture: the mark only, no button and no tooltip. */}
                      {c.card.back_image ? <TwoFaced tip={false} /> : null}
                      <ManaCost cost={c.card.mana_cost} symbolClass="size-3.5" />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </section>
      </div>
      <footer className="relative flex items-center justify-between px-14 pb-7 text-[15px] text-ink-faint">
        <span>
          Built with <Wordmark />
        </span>
        <span>{isoDate(deck.updated_at)}</span>
      </footer>
    </div>
  )
}

const fileName = (name: string) => `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'deck'}.png`

/** The code and the buttons stand beside the picture on a wide, lying screen and under it on any
 * other. The window is as wide as the picture can be with nothing left to scroll: the screen's height
 * less the header and the padding (or, with everything under it, less the code and buttons too). */
const BESIDE = {
  window:
    'w-[min(92vw,calc((96svh-17rem)*var(--share-ratio)))] max-md:w-full md:landscape:w-[min(92vw,calc((96svh-6.5rem)*var(--share-ratio)+19rem))]',
  body: 'flex flex-col md:landscape:flex-row',
  side: 'flex flex-col gap-4 px-5 pb-5 md:landscape:w-64 md:landscape:shrink-0 md:landscape:justify-between md:landscape:gap-6 md:landscape:border-l md:landscape:border-line md:landscape:pt-5',
}

/** Opens the deck's share: the picture, the share code, and the two ways to take the
 * picture. One window, no tabs. */
export function ShareDeck({ deck }: { deck: Deck }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button className="w-full" variant="outline" onClick={() => setOpen(true)}>
        <Share2 />
        Share
      </Button>
      <ShareDialog deck={deck} open={open} onOpenChange={setOpen} />
    </>
  )
}

export function ShareDialog({
  deck,
  open,
  onOpenChange,
}: {
  deck: Deck
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        icon={Share2}
        title={`Share ${deck.name}`}
        className={`max-w-none sm:max-w-none md:max-h-[96svh] ${BESIDE.window}`}
        bodyClassName="p-0"
        style={{ '--share-ratio': W / H } as React.CSSProperties}
      >
        <ShareWindow deck={deck} />
      </DialogContent>
    </Dialog>
  )
}

/** One of the two things the Android app's Share window hands over. */
function Pick({
  icon: Icon,
  title,
  line,
  on,
  onPick,
}: {
  icon: LucideIcon
  title: string
  line: string
  on: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onPick}
      className={cn(
        'flex min-h-15 w-full min-w-0 items-center gap-3 rounded-md border px-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
        on ? 'border-accent bg-accent/20' : 'border-line-strong bg-surface',
      )}
    >
      <Icon aria-hidden className="size-5 shrink-0 text-accent-hi" />
      <span className="min-w-0 grow">
        <span className="block text-base font-medium">{title}</span>
        <span className="block truncate text-xs text-ink-dim">{line}</span>
      </span>
      {on ? <Check aria-hidden className="size-5 shrink-0 text-accent-hi" /> : null}
    </button>
  )
}

/** The Share window's body. The code is read when the window opens; the picture is
 * neither drawn nor downloadable before it is there. */
export function ShareWindow({ deck }: { deck: Deck }) {
  const share = useShare(deck.id)
  const [busy, setBusy] = useState<'download' | 'copy' | null>(null)
  const [failed, setFailed] = useState(false)
  const picture = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const codeField = useRef<HTMLInputElement>(null)
  const [scale, setScale] = useState(0.4)
  // The preview is the picture itself, scaled to the dialog.
  useEffect(() => {
    const resize = () => frame.current && setScale(frame.current.clientWidth / W)
    const observer = new ResizeObserver(resize)
    const id = window.setTimeout(() => {
      resize()
      if (frame.current) observer.observe(frame.current)
    }, 0)
    return () => {
      window.clearTimeout(id)
      observer.disconnect()
    }
  }, [])
  const render = async () => {
    if (!picture.current) throw new Error('Nothing to draw')
    // The layout is authored at W×H; a 2× pixel ratio exports it at 3840×2160 (4K).
    const blob = await toBlob(picture.current, { width: W, height: H, pixelRatio: 2, cacheBust: false })
    if (!blob) throw new Error('The picture could not be drawn')
    return blob
  }
  const download = async () => {
    setBusy('download')
    setFailed(false)
    try {
      const url = URL.createObjectURL(await render())
      const a = document.createElement('a')
      a.href = url
      a.download = fileName(deck.name)
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      setFailed(true)
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }
  const copy = async () => {
    setBusy('copy')
    try {
      setFailed(false)
      // Plain HTTP leaves the clipboard out, and the browser's own error says nothing of it.
      if (!(await copyPicture(render))) {
        toast.error('Copying needs https. Use Download.')
        return
      }
    } catch (e) {
      setFailed(true)
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }
  const [copyingCode, setCopyingCode] = useState(false)
  const [codeFailed, setCodeFailed] = useState(false)
  const copyCode = async () => {
    const code = share.data?.code
    if (!code) return
    setCopyingCode(true)
    const ok = await copyText(code)
    setCodeFailed(!ok)
    setCopyingCode(false)
    if (!ok) {
      // Plain HTTP leaves the clipboard out: select the field and say so.
      codeField.current?.select()
      toast('Select the code, then copy it')
    }
  }
  // The app sends the picture with its code, so neither is offered before the code is there.
  const ready = share.data !== undefined
  const preview = (
    <div ref={frame} className="relative w-full overflow-hidden rounded-lg" style={{ aspectRatio: `${W} / ${H}` }}>
      {ready ? (
        <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `scale(${scale})` }}>
          <DeckPicture deck={deck} ref={picture} />
        </div>
      ) : (
        <div className="grid size-full place-items-center bg-surface">
          <Loading size="panel" label="Drawing the picture" />
        </div>
      )}
    </div>
  )
  const [what, setWhat] = useState<'picture' | 'code'>('picture')
  /** In the Android app: the chosen one into Downloads or the clipboard, or to another app. */
  const hand = async (how: 'download' | 'copy') => {
    if (!share.data) return
    setBusy(how)
    setFailed(false)
    try {
      if (what === 'code') {
        if (how === 'copy') await native('sendText', { text: share.data.code })
        else if (await copyText(share.data.code)) toast.success('Share code copied')
        else throw new Error('The code could not be copied')
      } else {
        const data = { name: fileName(deck.name), data: await base64(await render()) }
        if (how === 'copy') await native('sendPicture', { ...data, text: share.data.code })
        else {
          await native('savePicture', data)
          toast.success('The picture is in Downloads')
        }
      }
    } catch (e) {
      setFailed(true)
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }
  if (inApp)
    return (
      <div className={cn(BESIDE.body, 'max-md:min-h-full')}>
        <div className="min-w-0 grow p-4">{preview}</div>
        <div className={cn(BESIDE.side, 'max-md:grow max-md:px-0 max-md:pb-0')}>
          <div role="radiogroup" aria-label="What to share" className="flex flex-col gap-2.5 max-md:px-4">
            <Pick
              icon={ImageIcon}
              title="Picture"
              line={`PNG, ${W * 2} x ${H * 2}`}
              on={what === 'picture'}
              onPick={() => setWhat('picture')}
            />
            <Pick
              icon={FileText}
              title="Share code"
              line={share.data?.code ?? (share.isError ? errorText(share.error) : '')}
              on={what === 'code'}
              onPick={() => setWhat('code')}
            />
          </div>
          <div className="flex gap-2.5 max-md:mt-auto max-md:border-t max-md:border-line max-md:px-4 max-md:pt-3 max-md:pb-[calc(1.25rem+var(--edge-bottom))]">
            <Button
              variant="outline"
              className="h-12 min-w-0 flex-1 text-base"
              disabled={!ready || busy === 'copy'}
              busy={busy === 'download'}
              failed={failed}
              busyLabel={what === 'code' ? 'Copying' : 'Saving'}
              doneLabel={what === 'code' ? 'Copied' : 'Saved'}
              onClick={() => void hand('download')}
            >
              {what === 'code' ? <Copy /> : <Download />}
              {what === 'code' ? 'Copy' : 'Save'}
            </Button>
            <Button
              className="h-12 min-w-0 flex-[1.6] text-base"
              disabled={!ready || busy === 'download'}
              busy={busy === 'copy'}
              failed={failed}
              busyLabel={what === 'code' ? 'Opening' : 'Drawing'}
              doneLabel="Send"
              onClick={() => void hand('copy')}
            >
              <Send />
              Send
            </Button>
          </div>
        </div>
      </div>
    )
  return (
    <div className={BESIDE.body}>
      <div className="min-w-0 grow p-5">{preview}</div>
      <div className={BESIDE.side}>
        <section className="space-y-2">
          <h3 className="text-sm font-medium">Share code</h3>
          <p className="text-xs text-ink-dim">Paste it in Create deck, Aethertap import, on the Decks page.</p>
          {share.data ? (
            <>
              <Input
                ref={codeField}
                readOnly
                aria-label="Share code"
                value={share.data.code}
                className="h-8 font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                variant="outline"
                className="w-full"
                busy={copyingCode}
                failed={codeFailed}
                doneLabel="Copied"
                onClick={() => void copyCode()}
              >
                <Copy />
                Copy code
              </Button>
            </>
          ) : share.isError ? (
            <p className="text-xs text-bad">{errorText(share.error)}</p>
          ) : null}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-medium">Picture</h3>
          <div className="grid gap-2 sm:portrait:grid-cols-2">
            <Button
              variant="outline"
              className="w-full"
              onClick={() => void copy()}
              disabled={busy === 'download' || !ready}
              busy={busy === 'copy'}
              failed={failed}
              busyLabel="Copying"
              doneLabel="Copied"
            >
              <Copy />
              Copy image
            </Button>
            <Button
              className="w-full"
              onClick={() => void download()}
              disabled={busy === 'copy' || !ready}
              busy={busy === 'download'}
              failed={failed}
              busyLabel="Drawing"
              doneLabel="Downloaded"
            >
              <Download />
              Download PNG
            </Button>
          </div>
        </section>
      </div>
    </div>
  )
}
