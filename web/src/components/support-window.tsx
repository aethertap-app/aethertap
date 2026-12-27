import { Bitcoin, Coffee, Copy, ExternalLink, Gem, Heart } from 'lucide-react'
import { useRef, useState } from 'react'

import { Logo } from '@/components/aethertap'
import { Tip } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription } from '@/components/ui/dialog'
import { copyText } from '@/lib/share'
import { KO_FI, WALLETS } from '@/lib/support'
import { cn } from '@/lib/utils'

/** The link beside the version, and its window. Folded, as in the narrow sidebar, only the heart shows. */
export function Support({ folded = false }: { folded?: boolean }) {
  const [open, setOpen] = useState(false)
  const link = (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className={cn(
        'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-accent-hi outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 pointer-coarse:min-h-11',
        folded && 'w-10 px-0',
      )}
    >
      <Heart aria-hidden className={folded ? 'size-4' : 'size-3.5'} />
      <span className={cn(folded && 'sr-only')}>Support</span>
    </button>
  )
  return (
    <>
      {folded ? (
        <Tip content="Support" side="right" tapThrough>
          {link}
        </Tip>
      ) : (
        link
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          icon={Heart}
          title="Support Aethertap"
          className="sm:max-w-175"
          bodyClassName="gap-0 p-0 max-md:pb-(--edge-bottom) md:flex-row"
        >
          <SupportWays />
        </DialogContent>
      </Dialog>
    </>
  )
}

/** What the window holds: why, on the brand's dark ground in both looks, and where. */
export function SupportWays() {
  return (
    <>
      <div
        data-look="dark"
        className="flex shrink-0 flex-col gap-3.5 bg-ground p-5 text-sm text-ink-dim md:w-67.5 md:gap-4.5 md:px-6 md:py-7"
      >
        <Logo className="size-16 md:size-21" />
        <h3 className="text-xl font-semibold text-ink">Free for every table</h3>
        <DialogDescription className="text-ink-dim">
          Aethertap is free and stays free for every table and every friends group around the world. If it has earned a
          place in yours, consider contributing directly to its improvement by supporting the project.
        </DialogDescription>
        <p>Thank you for playing.</p>
      </div>
      <ul className="min-w-0 grow divide-y divide-line px-4.5">
        <li className="flex items-center gap-3.5 py-4">
          <div className="min-w-0 grow">
            <h3 className="flex items-center gap-2 text-sm font-medium text-ink">
              <Coffee aria-hidden className="size-4 text-accent" />
              Ko-fi
            </h3>
            <p className="text-sm text-ink-dim">Offer me a coffee.</p>
          </div>
          <Button asChild className="max-md:h-11 pointer-coarse:h-11">
            <a href={KO_FI} target="_blank" rel="noreferrer" aria-label="Open Ko-fi">
              <ExternalLink />
              Open
            </a>
          </Button>
        </li>
        {WALLETS.map((wallet) => (
          <Wallet key={wallet.name} {...wallet} />
        ))}
      </ul>
    </>
  )
}

function Wallet({ name, address, qr }: (typeof WALLETS)[number]) {
  const Icon = name === 'Bitcoin' ? Bitcoin : Gem
  const text = useRef<HTMLParagraphElement>(null)
  const [copying, setCopying] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    setCopying(true)
    const ok = await copyText(address)
    setFailed(!ok)
    setCopying(false)
    // Plain HTTP leaves the clipboard out: select the address so it can be copied by hand.
    if (!ok && text.current) window.getSelection()?.selectAllChildren(text.current)
  }
  const half = address.length / 2
  return (
    <li className="flex items-center gap-3.5 py-4">
      <img src={qr} alt={`QR code of the ${name} address`} className="size-26 shrink-0 rounded-md" />
      <div className="flex min-w-0 grow flex-col items-start gap-1.5">
        <h3 className="flex items-center gap-2 text-sm font-medium text-ink">
          <Icon aria-hidden className="size-4 text-accent" />
          {name}
        </h3>
        {/* Broken in the middle, never with one letter on a line of its own. */}
        <p ref={text} className="font-mono text-xs break-words text-ink-dim select-all">
          {address.slice(0, half)}
          <wbr />
          {address.slice(half)}
        </p>
        <Button
          type="button"
          variant="outline"
          className="max-md:h-11 pointer-coarse:h-11"
          aria-label={`Copy the ${name} address`}
          busy={copying}
          failed={failed}
          doneLabel="Copied"
          onClick={() => void copy()}
        >
          <Copy />
          Copy
        </Button>
        {failed ? <p className="text-xs text-ink-dim">Copy the selected address yourself</p> : null}
      </div>
    </li>
  )
}
