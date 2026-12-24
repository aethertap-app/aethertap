import { useEffect, useState } from 'react'

import { api, errorText } from '@/lib/api'

/** The server's verdict on a candidate password. The server is the only judge. */
export type Strength = { score: number; problems: string[] }

/** Asks the server how strong a candidate is. It is judged there and gone: never stored. While a
 * name is being chosen with the password, that name is given too, so the judge scores against it. */
export function checkPasswordStrength(candidate: string, username?: string): Promise<Strength> {
  return api<Strength>('/api/auth/password/strength', {
    method: 'POST',
    body: username === undefined ? { candidate } : { candidate, username },
  })
}

/** The pause in the typing that counts as done: one request per pause, not per keystroke. */
const WAIT_MS = 350

/** What the interface may believe: a verdict counts only for the text it was asked about. */
export function verdictFor(
  checked: { text: string; strength: Strength } | null,
  password: string,
): { strength: Strength | null; ok: boolean } {
  const strength = checked && checked.text === password ? checked.strength : null
  return { strength, ok: strength !== null && strength.problems.length === 0 }
}

/** The strength of a typed password: one debounced request per pause in the typing, and `ok`
 * only once the server has found nothing wrong with the text typed so far. */
export function usePasswordStrength(password: string, username?: string) {
  const [checked, setChecked] = useState<{ text: string; strength: Strength } | null>(null)
  useEffect(() => {
    if (!password) return
    const timer = setTimeout(() => {
      void checkPasswordStrength(password, username)
        .then((strength) => setChecked({ text: password, strength }))
        // An unanswered request says nothing, so it says nothing is right either: the button
        // stays disabled until the server itself finds nothing wrong.
        .catch((error: unknown) =>
          setChecked({
            text: password,
            strength: { score: 0, problems: [errorText(error)] },
          }),
        )
    }, WAIT_MS)
    return () => clearTimeout(timer)
  }, [password, username])
  return verdictFor(checked, password)
}
