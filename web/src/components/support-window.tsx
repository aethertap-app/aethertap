import { ChevronRight, ExternalLink, Heart } from 'lucide-react'

import { Dialog, DialogContent } from '@/components/ui/dialog'
import type { SUPPORT_LINKS } from '@/lib/support'

/** The ways to support Aethertap, each opening in the browser. */
export function SupportWindow({ links, onClose }: { links: typeof SUPPORT_LINKS; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        icon={Heart}
        title="Support Aethertap"
        description="Aethertap is free and stays free. If you enjoy it, you can help keep it going."
      >
        <ul className="space-y-3">
          {links.map((link) => (
            <li key={link.url}>
              <a
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-13 items-center gap-3 rounded-md border border-line-strong px-3.5 text-sm font-medium text-ink outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ExternalLink aria-hidden className="size-4.5 shrink-0 text-accent" />
                <span className="min-w-0 grow truncate">{link.label}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-faint" />
              </a>
            </li>
          ))}
        </ul>
        <p className="text-xs text-ink-dim">Links open in your browser.</p>
      </DialogContent>
    </Dialog>
  )
}
