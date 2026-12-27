import { api, type Me, type PasskeyRegistrationChallenge, type PasskeySignInChallenge } from '@/lib/api'
import { inApp } from '@/lib/app'

/** Whether this browser can hold a passkey: a secure context, and the browser's own JSON helpers.
 * Outside a secure context (plain HTTP on anything but localhost) the UI offers no passkeys at all, and
 * neither does the Android app: a passkey belongs to the server's own address, which the app is not at. */
export function passkeysOffered(): boolean {
  if (inApp) return false
  if (typeof window === 'undefined' || !window.isSecureContext) return false
  if (typeof PublicKeyCredential === 'undefined') return false
  return (
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function'
  )
}

/** Whether the browser prompt was closed by the user. That is not a failure to show: it just stops. */
export function passkeyCancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotAllowedError'
}

/** The browser's refusal of a ceremony, in words: a key the device already holds is said as such,
 * so it is not mistaken for the server being out of reach. Anything else is left as the browser
 * threw it, and the prompt the user closed stays one the screens show nothing for. */
function browserRefusal(error: unknown): unknown {
  if (error instanceof DOMException && error.name === 'InvalidStateError')
    return new Error('This device already has a passkey here')
  return error
}

/** Runs one step of the browser's ceremony, so its refusal arrives in words of its own. */
async function browserStep<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    throw browserRefusal(error)
  }
}

/** The browser's credential in the JSON the server stores, from its own `toJSON()`. */
function credentialJson(credential: Credential | null): unknown {
  if (!(credential instanceof PublicKeyCredential)) throw new Error('The browser gave no passkey')
  return credential.toJSON()
}

/** Adds a passkey for the signed in user: the browser makes the key, the server stores it. The
 * password is asked again, so a browser left signed in cannot add a way in of its own. */
export async function addPasskey(name: string, password: string): Promise<void> {
  const { ceremony, options } = await api<PasskeyRegistrationChallenge>('/api/auth/passkeys/start', {
    method: 'POST',
    body: { name, password },
  })
  const created = await browserStep(() =>
    navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
    }),
  )
  await api<void>('/api/auth/passkeys/finish', {
    method: 'POST',
    body: { ceremony, credential: credentialJson(created) },
  })
}

/** Signs in with any of the user's passkeys: no username, the browser discovers which key to use,
 * and a passkey skips two factor. */
export async function signInWithPasskey(): Promise<Me> {
  const { ceremony, options } = await api<PasskeySignInChallenge>('/api/auth/passkey/sign-in/start', {
    method: 'POST',
  })
  const asserted = await browserStep(() =>
    navigator.credentials.get({
      publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    }),
  )
  return api<Me>('/api/auth/passkey/sign-in/finish', {
    method: 'POST',
    body: { ceremony, credential: credentialJson(asserted) },
  })
}
