import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DEVICES,
  ME,
  METHODS,
  ROLES,
  USERS,
  type AuthMethods,
  type Device,
  type Me,
  type Role,
  type Settings,
  type User,
} from '@/lib/api'
import { BACKUPS, type Backups } from '@/lib/backups'
import { isoDate } from '@/lib/dates'
import { SETTINGS } from '@/lib/settings'
import { SettingsPage } from '@/pages/settings'

const me = (is_admin: boolean): Me => ({
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  must_set_totp: false,
  id: is_admin ? 1 : 2,
  username: is_admin ? 'admin' : 'dana',
  is_admin,
  must_choose_name: false,
  look: null,
})

const admin: User = {
  id: 1,
  username: 'admin',
  role_id: 1,
  is_admin: true,
  must_change_password: false,
  created_at: 1_764_000_000,
}
const dana: User = {
  id: 2,
  username: 'dana',
  role_id: 2,
  is_admin: false,
  must_change_password: true,
  created_at: 1_764_500_000,
}
const max: User = {
  id: 3,
  username: 'max',
  role_id: 1,
  is_admin: true,
  must_change_password: false,
  created_at: 1_764_600_000,
}

const roles: Role[] = [
  { id: 1, name: 'Admin' },
  { id: 2, name: 'User' },
  { id: 3, name: 'Friend' },
]

const laptop = { id: 3, name: 'This laptop', created_at: 1_764_000_000, last_used_at: null }

/** A browser that can hold a passkey, and one that cannot. */
function offerPasskeys(offered: boolean) {
  vi.stubGlobal('window', { isSecureContext: offered })
  vi.stubGlobal('PublicKeyCredential', {
    parseCreationOptionsFromJSON: () => ({}),
    parseRequestOptionsFromJSON: () => ({}),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const settings: Settings = {
  values: {
    setup_done: true,
    auto_tokens: true,
    require_totp: false,
  },
}

interface Shown {
  admin?: boolean
  methods?: AuthMethods
  devices?: Device[]
  values?: Partial<Settings['values']>
  backups?: Partial<Backups>
}

/** The whole page, as a browser shows it. `query` is what comes after `/settings?`. */
function page(query = '', { admin: is_admin = true, methods, devices = [], values, backups }: Shown = {}) {
  const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => [] }))
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient()
  client.setQueryData(ME, me(is_admin))
  client.setQueryData(METHODS, methods ?? { totp: false, passkeys: [] })
  client.setQueryData(DEVICES, devices)
  client.setQueryData(USERS, [admin, dana, max])
  client.setQueryData(ROLES, roles)
  client.setQueryData(BACKUPS, { on: true, keep: 7, failed: null, backups: [], ...backups })
  client.setQueryData(SETTINGS, { values: { ...settings.values, ...values } })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[query ? `/settings?${query}` : '/settings']}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("the page's menu", () => {
  it('gives the admin every section, the current one marked, Sign in carrying no parameter', () => {
    const html = page()
    expect(html).toContain('href="/settings"')
    for (const tab of ['devices', 'users', 'roles', 'server', 'backups']) {
      expect(html).toContain(`href="/settings?tab=${tab}"`)
    }
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('Change password')
  })

  it('gives everyone else their own two sections, whatever the address asks for', () => {
    for (const query of ['', 'tab=users', 'tab=server', 'tab=backups']) {
      const html = page(query, { admin: false })
      expect(html).toContain('href="/settings?tab=devices"')
      for (const tab of ['users', 'roles', 'server', 'backups']) expect(html).not.toContain(`?tab=${tab}`)
      expect(html).toContain('Change password')
    }
  })

  it('shows Sign in for a section that does not exist', () => {
    expect(page('tab=bogus')).toContain('Change password')
  })
})

describe('Sign in', () => {
  it('keeps who is signed in and the way to change the password', () => {
    const html = page('', { admin: false })
    expect(html).toContain('Signed in as')
    expect(html).toContain('dana')
    // The bar under the new password waits for the server, and so does the button.
    expect(html).toContain('Strength not checked yet')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Change password/)
    expect(html).toContain('Sign out everywhere')
  })

  it('turns two factor on and off', () => {
    const off = page()
    expect(off).toContain('>Off<')
    expect(off).toContain('Turn on')
    const on = page('', { methods: { totp: true, passkeys: [] } })
    expect(on).toContain('>On<')
    expect(on).toContain('Turn off')
  })

  it('cannot turn off two factor while the server requires it', () => {
    const html = page('', { methods: { totp: true, passkeys: [] }, values: { require_totp: true } })
    expect(html).toContain('Required on this server')
    expect(html).not.toContain('Turn off')
  })
})

const pixel: Device = { id: 1, name: 'Pixel 10', created_at: 1_764_000_000, last_used_at: 1_764_500_000 }

describe('Passkeys and devices', () => {
  it('says nothing about passkeys when the browser cannot hold one', () => {
    offerPasskeys(false)
    const html = page('tab=devices', { methods: { totp: false, passkeys: [laptop] } })
    expect(html).not.toContain('Add passkey')
    expect(html).not.toContain('This laptop')
  })

  it('lists the passkeys with their dates, each with a way to remove it', () => {
    offerPasskeys(true)
    const html = page('tab=devices', { methods: { totp: false, passkeys: [laptop] } })
    expect(html).toContain('Add passkey')
    expect(html).toContain(`Added ${isoDate(laptop.created_at)} · Last used Never`)
    expect(html).toContain('aria-label="Remove This laptop"')
  })

  it('says there are no passkeys yet', () => {
    offerPasskeys(true)
    expect(page('tab=devices')).toContain('No passkeys yet')
  })

  it('says so when no device is connected', () => {
    const html = page('tab=devices')
    expect(html).toContain('Phones and tablets')
    expect(html).not.toContain('Connect a device')
    expect(html).toContain('No device connected')
  })

  it('lists each device with its name and when it was last used', () => {
    const html = page('tab=devices', { devices: [pixel] })
    expect(html).toContain('aria-label="Remove Pixel 10"')
    expect(html).toContain(`Last used ${isoDate(pixel.last_used_at)}`)
    expect(html).not.toContain('No device connected')
  })
})

describe('Users', () => {
  it('lists the users with their state', () => {
    const html = page('tab=users')
    expect(html).toContain('Password not set yet')
    expect(html).toContain(isoDate(dana.created_at))
    expect(html).not.toContain('Change password')
  })

  it('gives everyone but the first account a role picker and a menu', () => {
    // The admin signs in as user 1, so that row is both the first account and yourself.
    const html = page('tab=users')
    for (const name of ['dana', 'max']) {
      expect(html).toContain(`Role for ${name}`)
      expect(html).toContain(`Rename, reset or delete ${name}`)
    }
    expect(html).not.toContain('Role for admin')
    expect(html).not.toContain('delete admin')
    expect(html).toContain('Role for the new user')
  })
})

describe('Roles', () => {
  it('shows each role with its users and no switch', () => {
    const html = page('tab=roles')
    expect(html).toContain('2 users')
    expect(html).toContain('1 user<')
    // The row is the name, the user count under it, and the menu for the owner's own roles.
    expect(html).not.toContain('data-slot="switch"')
  })

  it('renames and deletes custom roles only, and adds one by name', () => {
    const html = page('tab=roles')
    expect(html.match(/Rename or delete \w+/g)).toEqual(['Rename or delete Friend'])
    expect(html).toContain('New role name')
  })
})

describe('Server', () => {
  it('holds the two factor rule', () => {
    const html = page('tab=server', { values: { require_totp: true } })
    expect(html).toMatch(
      /data-state="checked"[^>]*aria-label="Require two factor"|aria-label="Require two factor"[^>]*data-state="checked"/,
    )
  })
})

describe('Backups', () => {
  const newest = { name: 'aethertap-20261217-041200.backup', size: 4_120_000, created_at: Date.now() / 1000 - 60 }

  it('asks for a passphrase before anything else', () => {
    const html = page('tab=backups', { backups: { on: false } })
    expect(html).toContain('Start backups')
    expect(html).not.toContain('Back up now')
  })

  it('lists the files kept, each with its download, and how many stay', () => {
    const html = page('tab=backups', { backups: { backups: [newest], keep: 9 } })
    expect(html).toContain('Backed up 1 minute ago')
    expect(html).toContain('4.1 MB')
    expect(html.split(`href="/api/backups/${newest.name}"`)).toHaveLength(3)
    expect(html).toContain('value="9"')
  })

  it('says why the last one failed, and has nothing to download before one succeeds', () => {
    const html = page('tab=backups', {
      backups: { failed: { error: 'No space left on the disk', at: Date.now() / 1000 } },
    })
    expect(html).toContain('backup failed')
    expect(html).toContain('No space left on the disk. Tried again every hour.')
    expect(html).not.toContain('Download latest')
  })
})
