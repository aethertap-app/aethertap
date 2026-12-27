import { QueryClient, useMutation, useQuery, type QueryKey } from '@tanstack/react-query'
import { toast } from 'sonner'

import { change, inApp, native } from '@/lib/app'
import { openOnHome } from '@/lib/nav'
import { hold } from '@/lib/offline'

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const ME = ['me'] as const
export const USERS = ['users'] as const
export const ROLES = ['roles'] as const

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
      refetchOnWindowFocus: false,
      // The app answers from the device with no network, so it is always asked.
      networkMode: inApp ? 'always' : 'online',
    },
    mutations: { networkMode: inApp ? 'always' : 'online' },
  },
})

/** Reads a query again once every change now on its way under that name has settled: the name is
 * the mutation key the query's changes carry, so a change of another deck or print does not hold
 * it. A refusal while newer changes are in flight must not write its own older guess back over
 * theirs: the cache is left to their answers, and the query is read from the server after the last
 * one ends. */
export function refetchWhenIdle(queryKey: QueryKey) {
  let stop: (() => void) | undefined
  const check = () => {
    if (queryClient.isMutating({ mutationKey: queryKey }) > 0) return
    stop?.()
    void queryClient.invalidateQueries({ queryKey })
  }
  stop = queryClient.getMutationCache().subscribe(check)
}

interface ApiInit {
  method?: string
  body?: unknown
  /** False for a change that is only the first of several: the app must not keep it for later. */
  wait?: boolean
}

const UNREACHED = 'Could not reach the server'

/** The app got no answer from the server, with Android's own reason; a browser gives a page none. */
class NoAnswer extends Error {
  readonly reason: string
  constructor(reason: string) {
    super(UNREACHED)
    this.reason = reason
  }
}

/** The status the app gives a read when neither the server nor the device has an answer. */
const NO_ANSWER = 599

/** How a change goes out from the app. Android hands the app no body with a page's own request, so a
 * change is given to it by hand; with the server out of reach it is kept on the device when it can be,
 * and answers as the server would have. */
async function askApp(path: string, { method = 'GET', body, wait = true }: ApiInit): Promise<Response> {
  // The moment is taken before the first try, and a new deck is sent under it as a key: when the
  // answer is lost the change waits under the same key, and the server makes the deck once.
  const at = Date.now()
  const sentBody =
    method === 'POST' && path === '/api/decks' && typeof body === 'object' && body !== null
      ? { ...body, made_key: at }
      : body
  const text = sentBody === undefined ? null : JSON.stringify(sentBody)
  const sent = await native<{ reached: boolean; status: number; body: string | null }>('call', {
    method,
    path,
    body: text,
  })
  if (sent.reached) return new Response(sent.body || null, { status: sent.status })
  const kept = async (asked: string) => {
    const answer = await native<{ body: string | null }>('kept', { path: asked })
    return answer.body === null ? null : (JSON.parse(answer.body) as unknown)
  }
  const held = wait ? await hold({ method, path, body }, kept, at) : null
  if (!held) throw new NoAnswer(sent.body ?? '')
  const edits = Object.fromEntries(
    Object.entries(held.edits).map(([where, value]) => [where, value === null ? null : JSON.stringify(value)]),
  )
  await change('wait', { method, path, body: text, kind: held.kind, about: held.about, detail: held.detail, at, edits })
  return held.answer === null ? new Response(null, { status: 204 }) : Response.json(held.answer)
}

/** The one request function. Every call carries the app's header, which the server requires on
 * writes, and a 401 anywhere drops the app to sign in. In the Android app the reads go the same way,
 * and the app answers them; the changes go to the app by hand. */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  // A file goes as it is, such as a backup; anything else as JSON.
  const blob = init.body instanceof Blob ? init.body : null
  const response =
    inApp && (init.method ?? 'GET') !== 'GET'
      ? await askApp(path, init)
      : await fetch(path, {
          method: init.method ?? 'GET',
          headers: {
            'X-Aethertap': '1',
            ...(init.body === undefined ? {} : { 'Content-Type': blob ? blob.type : 'application/json' }),
          },
          body: init.body === undefined ? undefined : (blob ?? JSON.stringify(init.body)),
          credentials: 'same-origin',
        })
  if (response.status === NO_ANSWER) throw new NoAnswer(await response.text())
  if (response.status === 401 && path !== '/api/auth/sign-in') await sessionEnded()
  if (!response.ok) {
    let message = 'Request failed'
    try {
      const body = (await response.json()) as { error?: string }
      if (body.error) message = body.error
    } catch {
      // The body was not JSON; the status says enough.
    }
    throw new ApiError(response.status, message)
  }
  if (response.status === 204) return undefined as unknown as T
  return (await response.json()) as T
}

/** The sign in: a username and a password, plus the code from an authenticator app when the user
 * has two factor on (the first answer asks for it). An unknown name and a wrong password read the
 * same. */
export function signIn(username: string, password: string, code?: string) {
  // A phone keyboard's space after a picked name must not make a right password read as wrong.
  const name = username.trim()
  return api<Me>('/api/auth/sign-in', {
    method: 'POST',
    body: code === undefined ? { username: name, password } : { username: name, password, code },
  })
}

/** The signed in user, read from the cached ME query the app gates on. */
export function useMe() {
  return useQuery({ queryKey: ME, queryFn: () => api<Me>('/api/auth/me'), staleTime: Infinity })
}

/** After signing out on purpose: the app shows the sign-in screen again, and nothing the last user
 * had loaded is left for the next one. */
export function signedOut(me: Me) {
  openOnHome()
  queryClient.setQueryData(ME, me)
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== ME[0] })
}

/** When the session ended by itself, behind the page: nothing the last user had loaded is left for
 * the next one, and the page asks again who is signed in, which shows the sign-in screen. */
export function sessionEnded() {
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== ME[0] })
  return queryClient.invalidateQueries({ queryKey: ME })
}

export function useSignOut() {
  return useMutation({
    mutationFn: () => api<Me>('/api/auth/sign-out', { method: 'POST' }),
    onSuccess: signedOut,
    onError: (error) => toast.error(errorText(error)),
  })
}

export const METHODS = ['methods'] as const

/** The signed in user's own ways in: two factor and their passkeys. */
export function useMethods() {
  return useQuery({ queryKey: METHODS, queryFn: () => api<AuthMethods>('/api/auth/methods'), staleTime: Infinity })
}

export const DEVICES = ['devices'] as const

/** The signed in user's own phones and tablets, each a session under a name. */
export function useDevices() {
  return useQuery({ queryKey: DEVICES, queryFn: () => api<Device[]>('/api/devices'), staleTime: Infinity })
}

/** The words a failure shows, from one place. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof NoAnswer) return error.reason ? `${UNREACHED}: ${error.reason}` : UNREACHED
  // A fetch that never went out is a TypeError, and reads as the server out of reach; a failure
  // with words of its own, a browser's refusal of a passkey for one, shows them.
  if (error instanceof Error && error.message && !(error instanceof TypeError)) return error.message
  return UNREACHED
}

export interface Me {
  signed_in: boolean
  /** The password was right and the code from an authenticator app is still wanted; true only
   * from sign in. */
  needs_code: boolean
  must_change_password: boolean
  /** This server requires two factor and the user has none yet: nothing else opens until it is set
   * up. */
  must_set_totp: boolean
  /** The signed in user's number; null when signed out, as the name is. */
  id: number | null
  /** The signed in user's name; null when signed out. */
  username: string | null
  is_admin: boolean
  /** How the app looks for this user; null when signed out. */
  look: 'dark' | 'light' | 'device' | null
  /** True while the first account has not yet confirmed its name; only that account, and only
   * once: the app then asks it to keep its name or pick another. */
  must_choose_name: boolean
}

/** One of the signed in user's passkeys. */
export interface Passkey {
  id: number
  name: string
  created_at: number
  last_used_at: number | null
}

/** One of the signed in user's devices: a session under the name the app signed in with. */
export interface Device {
  id: number
  name: string
  created_at: number
  /** When its session was last used or pushed back. */
  last_used_at: number
}

/** The signed in user's own ways in, as Settings shows them. */
export interface AuthMethods {
  /** Whether two factor is on for the signed in user. */
  totp: boolean
  passkeys: Passkey[]
}

/** What turning two factor on offers first: a pending secret, live once a code from it is confirmed. */
export interface TotpStart {
  /** The secret in base32, for typing into an app by hand. */
  secret: string
  uri: string
  /** The QR of that URI, as an SVG string; never injected as HTML. */
  qr_svg: string
}

/** What starts a passkey ceremony: the id to finish with, and the options for the browser's own
 * JSON helper, which is the `publicKey` member alone. */
export interface PasskeyRegistrationChallenge {
  ceremony: string
  options: PublicKeyCredentialCreationOptionsJSON
}

/** The same, for signing in. */
export interface PasskeySignInChallenge {
  ceremony: string
  options: PublicKeyCredentialRequestOptionsJSON
}

/** One of the instance's users, as the admin's list shows them. */
export interface User {
  id: number
  username: string
  /** The user's role; id 1 is the Admin role and makes them an admin. */
  role_id: number
  is_admin: boolean
  must_change_password: boolean
  created_at: number
}

/** One of the instance's roles. The two built in (ids 1 Admin and 2 User, from the migration)
 * keep their names. */
export interface Role {
  id: number
  name: string
}

/** A user just made or reset: their one-time password, answered once and never again. */
export interface NewPassword {
  id: number
  username: string
  one_time_password: string
}

export interface Settings {
  values: {
    setup_done: boolean
    auto_tokens: boolean
    /** Every user must have two factor. */
    require_totp: boolean
  }
}

export interface Sheet {
  page_width_mm: number
  page_height_mm: number
  columns: number
  rows: number
  bleed_mm: number
  gap_x_mm: number
  gap_y_mm: number
  dpi: number
  /** The DPI follows the art picked; the app works it out and writes `dpi`. */
  dpi_auto: boolean
  offset_x_mm: number
  offset_y_mm: number
  rotation_deg: number
  page_lines: boolean
  page_numbers: boolean
  guides: boolean
  guide_color: string
  guide_width_mm: number
  guide_shape: 'corners' | 'outline' | 'ticks'
  guide_length_mm: number
  guide_place: 'inside' | 'centre' | 'outside'
  cutting: {
    cut_layer: boolean
    cut_file: boolean
    fill_gaps: boolean
    cut_spot: string
    marks: 'none' | 'silhouette'
    marks_inset_mm: number
  }
  ai: {
    enabled: boolean
    double_pass: boolean
    apply: 'all' | 'low_res'
  }
  art: {
    /** Contributors to prefer; empty for any. */
    contributors: string[]
    /** Tags to prefer; empty for any. */
    tags: string[]
    text: string
    language: string
    /** The resolution floor a picked scan must reach; null takes the print's own DPI. */
    min_dpi: number | null
  }
}

export interface Preset {
  id: number
  name: string
  sheet: Sheet
  /** The built-in layout: never saved over, renamed or deleted. */
  locked: boolean
}
