import { CircleAlert, Copy, RotateCw, Send } from 'lucide-react'
import { Component, useRef, useState } from 'react'

import { VersionLine } from '@/components/about'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/share'

const ISSUES = 'https://github.com/aethertap-app/aethertap/issues'
const DISCORD = 'https://discord.gg/UDN7utgGsj'
const LINK = 'text-accent-hi underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Shows the error screen in place of what broke while drawing. */
export class ErrorBoundary extends Component<{ children: React.ReactNode }, { failed: { error: unknown } | null }> {
  override state: { failed: { error: unknown } | null } = { failed: null }

  static getDerivedStateFromError(error: unknown) {
    return { failed: { error } }
  }

  override render() {
    const { failed } = this.state
    return failed ? <ErrorScreen error={failed.error} path={window.location.pathname} /> : this.props.children
  }
}

/** What broke, to be copied into a report, and the way back in. */
export function ErrorScreen({ error, path }: { error: unknown; path: string }) {
  const report = useRef<HTMLDivElement>(null)
  const [copying, setCopying] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const copy = async () => {
    if (!report.current) return
    setCopying(true)
    const ok = await copyText(report.current.innerText)
    setCopyFailed(!ok)
    setCopying(false)
    // Plain HTTP leaves the clipboard out: select the report so it can be copied by hand.
    if (!ok) window.getSelection()?.selectAllChildren(report.current)
  }
  return (
    <main className="flex min-h-svh bg-ground max-md:bg-surface md:items-center md:justify-center md:p-10">
      <section className="flex w-full flex-col overflow-hidden bg-surface md:max-w-155 md:rounded-xl md:border md:border-line md:shadow-raised">
        <header className="border-b border-line bg-raised/40 max-md:pt-(--edge-top)">
          <p className="flex h-14 items-center gap-3 px-5 text-sm font-semibold tracking-wider text-ink-dim uppercase">
            <CircleAlert aria-hidden className="size-5 text-accent" />
            Error
          </p>
        </header>
        <div className="flex grow flex-col gap-4.5 px-5 py-6 max-md:pb-[calc(1.5rem+var(--edge-bottom))]">
          <div role="alert" className="space-y-2">
            <h1 className="text-[1.375rem] leading-tight font-semibold tracking-tight">This page stopped working</h1>
            <p className="text-[0.9375rem] text-ink-dim">
              Please report it on{' '}
              <a href={ISSUES} target="_blank" rel="noreferrer" className={LINK}>
                GitHub
              </a>{' '}
              or{' '}
              <a href={DISCORD} target="_blank" rel="noreferrer" className={LINK}>
                Discord
              </a>
            </p>
          </div>
          <div className="space-y-2">
            <h2 className="text-[0.8125rem] font-medium text-ink-dim">What happened</h2>
            <div
              ref={report}
              className="max-h-60 overflow-y-auto rounded-md border border-line bg-raised px-3.5 py-3 font-mono text-[0.8125rem] leading-relaxed wrap-anywhere text-ink-dim"
            >
              {/* Paragraphs would be copied with empty lines between them. */}
              <div>{error instanceof Error ? error.message : String(error)}</div>
              <div>{path}</div>
              <div>
                <VersionLine />
              </div>
            </div>
          </div>
          <div className="flex gap-2.5 max-md:mt-auto max-md:flex-col-reverse md:justify-end">
            <Button
              variant="outline"
              className="h-11"
              busy={copying}
              failed={copyFailed}
              doneLabel="Copied"
              onClick={() => void copy()}
            >
              <Copy />
              Copy
            </Button>
            <Button variant="outline" className="h-11" asChild>
              <a href={ISSUES} target="_blank" rel="noreferrer">
                <Send />
                GitHub Issues
              </a>
            </Button>
            <Button className="h-11" onClick={() => window.location.reload()}>
              <RotateCw />
              Reload
            </Button>
          </div>
        </div>
      </section>
    </main>
  )
}
