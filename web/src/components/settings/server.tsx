import { ShieldCheck } from 'lucide-react'

import { Box } from '@/components/layout'
import { Row } from '@/components/settings/parts'
import { Switch } from '@/components/ui/switch'
import type { Settings } from '@/lib/api'
import { useSaveSettings } from '@/lib/settings'

/** What every user of this server must do to sign in. */
export function SignInRules({ settings }: { settings: Settings }) {
  const save = useSaveSettings()
  return (
    <Box title="Signing in" icon={ShieldCheck}>
      <Row
        title="Require two factor"
        help="At their next sign in, everyone without two factor sets it up before anything else opens. You too."
      >
        <label className="flex min-h-11 w-fit items-center lg:ml-auto">
          <Switch
            aria-label="Require two factor"
            checked={settings.values.require_totp}
            disabled={save.isPending}
            onCheckedChange={(on) => save.mutate({ require_totp: on })}
          />
        </label>
      </Row>
    </Box>
  )
}
