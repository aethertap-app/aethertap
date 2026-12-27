import { useQuery } from '@tanstack/react-query'
import {
  Archive,
  Bell,
  KeyRound,
  Rss,
  Server,
  Settings as SettingsIcon,
  Shield,
  Smartphone,
  SunMoon,
  Users as UsersIcon,
  type LucideIcon,
} from 'lucide-react'
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'

import { Attributions, VersionLine } from '@/components/about'
import { AccountRows } from '@/components/account-rows'
import { ThisApp } from '@/components/app-parts'
import { Loading } from '@/components/aethertap'
import { Notice, Page, PageHeader } from '@/components/layout'
import { Support } from '@/components/support-window'
import { UpdateNotice } from '@/components/update-notice'
import { Appearance } from '@/components/settings/appearance'
import { Backups } from '@/components/settings/backups'
import { Devices, Passkeys } from '@/components/settings/devices'
import { NewsFeeds } from '@/components/settings/news'
import { Notifications } from '@/components/settings/notifications'
import { Roles } from '@/components/settings/roles'
import { SignInRules } from '@/components/settings/server'
import { Password, Protection } from '@/components/settings/sign-in'
import { Users } from '@/components/settings/users'
import { Card } from '@/components/ui/card'
import {
  ROLES,
  USERS,
  api,
  errorText,
  useDevices,
  useMe,
  useMethods,
  type Role,
  type Settings,
  type User,
} from '@/lib/api'
import { controlClass } from '@/lib/control'
import { inApp } from '@/lib/app'
import { passkeysOffered } from '@/lib/passkeys'
import { useSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

type Tab = 'signin' | 'devices' | 'appearance' | 'notifications' | 'news' | 'users' | 'roles' | 'server' | 'backups'

interface Entry {
  value: Tab
  label: string
  icon: LucideIcon
}

/** Everyone's own sections, then the admin's. The address keeps the choice, `?tab=users`, so a
 * reload and the back button keep it too; Sign in is the default and carries no parameter. */
const YOU: Entry[] = [
  { value: 'signin', label: 'Sign in', icon: KeyRound },
  { value: 'devices', label: 'Passkeys and devices', icon: Smartphone },
  { value: 'appearance', label: 'Appearance', icon: SunMoon },
  // The Android app alone can tell of something while it is closed.
  ...(inApp ? [{ value: 'notifications' as const, label: 'Notifications', icon: Bell }] : []),
]
const ADMIN: Entry[] = [
  { value: 'users', label: 'Users', icon: UsersIcon },
  { value: 'roles', label: 'Roles', icon: Shield },
  { value: 'news', label: 'News', icon: Rss },
  { value: 'server', label: 'Server', icon: Server },
  // Backups are on the web alone: the app cannot hand a file to the server as it is.
  ...(inApp ? [] : [{ value: 'backups' as const, label: 'Backups', icon: Archive }]),
]

export function SettingsPage() {
  const me = useMe()
  const [params, setParams] = useSearchParams()
  const requested = params.get('tab')
  const admin = me.data?.is_admin ?? false
  const tab = [...YOU, ...(admin ? ADMIN : [])].find((e) => e.value === requested)?.value ?? 'signin'
  // A section this person cannot see, or one that does not exist, shows Sign in; the address
  // follows, replaced so the back button does not pass through it. Only once `me` has loaded:
  // while it is on its way there is nothing to judge the address against.
  useEffect(() => {
    if (me.data && tab === 'signin' && requested !== null) setParams({}, { replace: true })
  }, [me.data, tab, requested, setParams])
  return (
    <Page
      foot={
        <>
          <Attributions />
          {/* The sidebar says it where there is one. */}
          <div className="flex flex-wrap items-center justify-center gap-x-0.5 md:hidden">
            <VersionLine />
            <UpdateNotice />
            <Support />
          </div>
        </>
      }
    >
      <div className="mx-auto max-w-400">
        <PageHeader title="Settings" icon={SettingsIcon} />
        {/* Clipped at the page's own edges: a section sliding in must not widen a phone's page. */}
        <div className="-mx-4 grid items-start gap-4 overflow-x-clip px-4 sm:-mx-6 sm:px-6 md:grid-cols-[15rem_minmax(0,1fr)] md:gap-6">
          <Menu tab={tab} admin={admin} />
          {/* The key plays the slide again for each section. */}
          <div key={tab} className="slide-in min-w-0 space-y-4 md:space-y-6">
            {tab === 'signin' ? (
              <>
                <Password />
                <Protection />
              </>
            ) : null}
            {tab === 'devices' ? (
              <>
                {passkeysOffered() ? <Passkeys /> : null}
                <Devices />
                {inApp ? <ThisApp /> : null}
              </>
            ) : null}
            {tab === 'appearance' ? <Appearance /> : null}
            {tab === 'notifications' ? <Notifications /> : null}
            {tab === 'users' ? <Users /> : null}
            {tab === 'roles' ? <Roles /> : null}
            {tab === 'news' ? <NewsFeeds /> : null}
            {tab === 'backups' ? <Backups /> : null}
            {tab === 'server' ? <WithSettings>{(settings) => <SignInRules settings={settings} />}</WithSettings> : null}
            <AccountRows />
          </div>
        </div>
      </div>
    </Page>
  )
}

/** Only the sections that need the settings wait for them, or fail with them. */
function WithSettings({ children }: { children: (settings: Settings) => React.ReactNode }) {
  const settings = useSettings()
  if (settings.isError) return <Notice tone="bad">{errorText(settings.error)}</Notice>
  if (!settings.data) return <Loading label="Opening settings" />
  return children(settings.data)
}

const link = (tab: Tab) => ({ search: tab === 'signin' ? '' : `?tab=${tab}` })

/** The page's own menu, drawn like the sidebar; a phone has chips that wrap instead. */
function Menu({ tab, admin }: { tab: Tab; admin: boolean }) {
  const methods = useMethods()
  const devices = useDevices()
  const users = useQuery({ queryKey: USERS, queryFn: () => api<User[]>('/api/users'), enabled: admin })
  const roles = useQuery({ queryKey: ROLES, queryFn: () => api<Role[]>('/api/roles'), enabled: admin })
  const counts: Partial<Record<Tab, number>> = {
    devices: (passkeysOffered() ? (methods.data?.passkeys.length ?? 0) : 0) + (devices.data?.length ?? 0),
    users: users.data?.length,
    roles: roles.data?.length,
  }
  const item = ({ value, label, icon: Icon }: Entry) => (
    <Link
      key={value}
      to={link(value)}
      aria-current={value === tab ? 'page' : undefined}
      className={cn(
        'flex h-10 items-center gap-3 rounded-md px-3 text-sm text-sidebar-foreground no-underline outline-hidden transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2',
        value === tab && 'bg-accent/20! font-medium text-sidebar-accent-foreground',
      )}
    >
      <Icon aria-hidden className={cn('size-4.5 shrink-0', value === tab ? 'text-accent' : 'text-ink-faint')} />
      <span className="truncate">{label}</span>
      {counts[value] ? <span className="ml-auto text-xs font-semibold text-highlight">{counts[value]}</span> : null}
    </Link>
  )
  return (
    <>
      <Card className="gap-0 bg-surface p-2 shadow-raised max-md:hidden">
        <nav aria-label="Settings sections" className="space-y-1">
          <Divider>User</Divider>
          {YOU.map(item)}
          {admin ? (
            <>
              <Divider>Admin</Divider>
              {ADMIN.map(item)}
            </>
          ) : null}
        </nav>
      </Card>
      <nav aria-label="Settings sections" className="flex flex-wrap gap-2 md:hidden">
        {[...YOU, ...(admin ? ADMIN : [])].map(({ value, label }) => (
          <Link
            key={value}
            to={link(value)}
            aria-current={value === tab ? 'page' : undefined}
            className={controlClass(value === tab)}
          >
            {label}
          </Link>
        ))}
      </nav>
    </>
  )
}

/** The line that names a group, as in the sidebar. */
function Divider({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2 pt-2 pb-1.5 text-2xs tracking-wider text-ink-faint uppercase">
      <span aria-hidden className="h-px grow bg-line" />
      {children}
      <span aria-hidden className="h-px grow bg-line" />
    </div>
  )
}
