import { Input } from '@/components/ui/input'
import type { Strength } from '@/lib/strength'

/** The strength bar under a new password: the zxcvbn score in four segments, and in the
 * server's own words what is still wrong. */
export function StrengthBar({ strength }: { strength: Strength | null }) {
  const score = strength?.score ?? 0
  const tone = score >= 4 ? 'bg-good' : score >= 1 ? 'bg-wait' : 'bg-bad'
  return (
    <div aria-live="polite" className="space-y-1">
      <div
        className="flex gap-1"
        role="img"
        aria-label={strength ? `Strength ${strength.score} of 4` : 'Strength not checked yet'}
      >
        {[0, 1, 2, 3].map((segment) => (
          <span key={segment} className={`h-1 flex-1 rounded-full ${segment < score ? tone : 'bg-line'}`} />
        ))}
      </div>
      {strength?.problems.map((problem) => (
        <p key={problem} className="text-xs text-bad">
          {problem}
        </p>
      ))}
    </div>
  )
}

/** Whose password a form sets, for password managers alone: without a name in the form they keep
 * filling the old password in at sign in. */
export function PasswordOwner({ username }: { username: string | null | undefined }) {
  if (!username) return null
  return (
    <Input
      className="sr-only size-px p-0"
      autoComplete="username"
      value={username}
      readOnly
      tabIndex={-1}
      aria-hidden="true"
    />
  )
}
