/** The Android app's own part. The app is this interface in a window, and what a page cannot do by
 * itself it asks of the app here: reaching the user's server, keeping changes while it is out of
 * reach, the camera, Android's share list. In a browser there is no app and nothing here runs. */

import { useSyncExternalStore, useState } from 'react'

interface Tauri {
  core: {
    invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>
    addPluginListener: <T>(
      plugin: string,
      event: string,
      heard: (what: T) => void,
    ) => Promise<{ unregister: () => Promise<void> }>
  }
}

const tauri = (globalThis as { __TAURI__?: Tauri }).__TAURI__

/** Whether the interface runs in the Android app. */
export const inApp = tauri !== undefined

/** A change kept on the device until the server has it. */
export interface WaitingChange {
  id: number
  method: string
  path: string
  kind: 'deck' | 'print' | 'game'
  about: string
  detail: string
  /** When it was made, in Unix milliseconds. */
  at: number
}

/** How much room Android's own areas take at the screen's edges, in the page's px. */
export interface ScreenEdges {
  top: number
  bottom: number
  keyboard: boolean
}

export interface AppState {
  /** The server's address; null until the app is connected. */
  server: string | null
  /** The last try got no answer. */
  offline: boolean
  waiting: WaitingChange[]
  /** Words for a waiting change the server would not take, told once. */
  refused: string | null
  /** Decks made while offline that the server has numbered since, by the number they had. */
  settled: Record<string, number>
  /** Bytes of card pictures kept on the device. */
  pictures: number
  /** The session ended while changes waited: the page forgets the last user and asks again who is
   * signed in; an older app does not send it. */
  ended?: boolean
  /** The choices of being told of waiting prints and games, and whether Android has
   * notifications off; an older app does not send them. */
  notices?: { prints: boolean; games: boolean; blocked: boolean }
  /** The path a tap asked the page to open, told once; an older app does not send it. */
  open?: string | null
  /** How much room Android's own areas take at the screen's edges; an older app does not send it. */
  edges?: ScreenEdges
  /** The app's own version; an older app does not send it. */
  version?: string
}

const NOWHERE: AppState = {
  server: null,
  offline: false,
  waiting: [],
  refused: null,
  settled: {},
  pictures: 0,
}

let state = NOWHERE
const listeners = new Set<(now: AppState, before: AppState) => void>()

/** The path the app handed over that the page has not gone to yet. It stays across the states that
 * follow it, until the page opens it; a handover of the same path later opens it again. */
let opening: string | null = null

/** Asks the app for something. What it answers with is in the app's own words when it fails. */
export async function native<T = void>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!tauri) throw new Error('This needs the Android app')
  try {
    return await tauri.core.invoke<T>(`plugin:bridge|${command}`, args)
  } catch (error) {
    // The app refuses with plain words, or with an object that holds them.
    const words = typeof error === 'string' ? error : (error as { message?: unknown } | null)?.message
    throw new Error(typeof words === 'string' && words ? words : 'Something went wrong', { cause: error })
  }
}

/** Writes the screen's edges to the page's root, so the page keeps its buttons clear of Android's
 * areas; without edges, as from an older app, the page is left alone. */
export function writeEdges(edges: ScreenEdges | undefined): void {
  if (edges === undefined) return
  const root = document.documentElement
  root.style.setProperty('--edge-top', `${edges.top}px`)
  root.style.setProperty('--edge-bottom', `${edges.bottom}px`)
  if (edges.keyboard) root.setAttribute('data-keyboard', '')
  else root.removeAttribute('data-keyboard')
}

function take(next: AppState) {
  writeEdges(next.edges)
  const before = state
  // A path the app hands over stays with the page, whatever states come after it.
  if (next.open) opening = next.open
  state = next
  for (const heard of listeners) heard(next, before)
}

/** The path the app handed over that the page must open, and null when there is none. Taking it
 * says the page has gone there, so a path is not opened twice; a handover after it opens again. */
export function takeOpening(): string | null {
  const path = opening
  opening = null
  return path
}

/** For a command that answers with the new state. */
export async function change(command: string, args: Record<string, unknown> = {}): Promise<AppState> {
  take(await native<AppState>(command, args))
  return state
}

/** Reads the app's state and follows it; the interface opens after it. */
export async function openApp(): Promise<void> {
  if (!tauri) return
  await tauri.core.addPluginListener<AppState>('bridge', 'state', take)
  await change('state')
}

export const appState = () => state

/** Follows the state outside of a component. */
export function onApp(heard: (now: AppState, before: AppState) => void): () => void {
  listeners.add(heard)
  return () => {
    listeners.delete(heard)
  }
}

export function useApp(): AppState {
  return useSyncExternalStore(onApp, appState, () => NOWHERE)
}

/** Before an action that forgets what the app kept: while changes wait, the window asks first; with
 * none waiting, the action goes at once, as it does in a browser. */
export function useLeaveAsk(leave: () => void) {
  const { waiting } = useApp()
  const [open, setOpen] = useState(false)
  return {
    open,
    setOpen,
    /** The trigger's tap: asks while changes wait, and goes at once when none do. */
    ask: () => (waiting.length > 0 ? setOpen(true) : leave()),
    /** What the window's button does: closes it and goes on. */
    go: () => {
      setOpen(false)
      leave()
    },
  }
}

/** A short tap under the finger; nothing in a browser. */
export function tap(kind: 'tick' | 'press' = 'tick') {
  if (inApp) void native('haptic', { kind }).catch(() => undefined)
}

/** The waiting changes that belong to a deck. */
export const deckWaits = (waiting: WaitingChange[], id: number) =>
  waiting.some((w) => w.path === `/api/decks/${id}` || w.path.startsWith(`/api/decks/${id}/`)) ||
  // A deck made while offline waits under its own creation.
  waiting.some((w) => w.method === 'POST' && w.path === '/api/decks' && w.at === -id)

/** A picture as the app takes it. */
export async function base64(blob: Blob): Promise<string> {
  const reader = new FileReader()
  const read = new Promise<string>((done, failed) => {
    reader.onload = () => done(String(reader.result).split(',', 2)[1] ?? '')
    reader.onerror = () => failed(new Error('The picture could not be read'))
  })
  reader.readAsDataURL(blob)
  return read
}
