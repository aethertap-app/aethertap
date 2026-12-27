import { useQuery } from '@tanstack/react-query'
import { House, Layers, LogOut, Search, Settings as SettingsIcon, Swords, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { createBrowserRouter, NavLink, Navigate, Route, RouterProvider, Routes, useLocation } from 'react-router'

import { AppBehind, VersionLine } from '@/components/about'
import { Logo, Loading, Wordmark } from '@/components/aethertap'
import { OfflineTag, WaitingBar, LeaveAsk } from '@/components/app-parts'
import { Notice, Tip } from '@/components/layout'
import { Support } from '@/components/support-window'
import { UpdateNotice } from '@/components/update-notice'
import { ToTop } from '@/components/to-top'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { ME, api, errorText, useSignOut, type Me } from '@/lib/api'
import { useSettledDeck } from '@/lib/app-sync'
import { useLeaveAsk } from '@/lib/app'
import { wear } from '@/lib/look'
import { sidebarStartsOpen } from '@/lib/nav'
import { useSettings } from '@/lib/settings'
import { migrateStored, useWaitingGames } from '@/lib/game'
import { cn } from '@/lib/utils'
import { VERSION } from '@/lib/version'
import { DeckPage } from '@/pages/deck'
import { DecksPage } from '@/pages/decks'
import { GamesPage } from '@/pages/games'
import { GameTable } from '@/pages/game-table'
import { GameWalk } from '@/pages/game-walk'
import { HomePage } from '@/pages/home'
import { PrintPage } from '@/pages/print'
import { SearchPage } from '@/pages/search'
import { SettingsPage } from '@/pages/settings'
import { WatchGame } from '@/pages/watch-game'
import { ChooseName, SetPassword, SetUpTwoFactor, SignIn } from '@/screens/auth'
import { ErrorBoundary } from '@/screens/error'
import { Setup } from '@/screens/setup'

interface Entry {
  to: string
  label: string
  icon: LucideIcon
  page: React.ReactNode
  /** Other paths that belong to this entry. */
  also?: string
}

/** The sidebar's groups in order, each entry with its page. The routes are read from here. */
const GROUPS: { name: string | null; entries: Entry[] }[] = [
  {
    name: null,
    entries: [
      { to: '/', label: 'Home', icon: House, page: <HomePage /> },
      { to: '/decks', label: 'Decks', icon: Layers, page: <DecksPage />, also: '/prints/' },
      { to: '/search', label: 'Search', icon: Search, page: <SearchPage /> },
      { to: '/games', label: 'Games', icon: Swords, page: <GamesPage /> },
    ],
  },
  {
    name: 'Management',
    entries: [{ to: '/settings', label: 'Settings', icon: SettingsIcon, page: <SettingsPage /> }],
  },
]

function Centered({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-svh items-center justify-center bg-ground px-4">{children}</main>
}

/** Nothing under the gate renders or asks the API until the server says who is signed in. */
export function App() {
  const me = useQuery({ queryKey: ME, queryFn: () => api<Me>('/api/auth/me'), staleTime: Infinity })
  const look = me.data?.look
  // Signed out, the screen keeps what was worn last.
  useEffect(() => {
    if (look) wear(look)
  }, [look])
  // A check that fails after the first keeps the page: only the first look can show an error.
  if (!me.data)
    return me.isError ? (
      <Centered>
        <Notice tone="bad">{errorText(me.error)}</Notice>
      </Centered>
    ) : (
      <Centered>
        <Loading label="Opening Aethertap" />
      </Centered>
    )
  if (!me.data.signed_in) return <SignIn />
  if (me.data.must_change_password) return <SetPassword />
  if (me.data.must_set_totp) return <SetUpTwoFactor />
  if (me.data.must_choose_name) return <ChooseName />
  // The move of the old keys runs before any page reads the storage, once the signed-in user is
  // known; a page that reloads on the table's own address would otherwise read before it.
  if (me.data.id !== null && me.data.username !== null) migrateStored(me.data.id, me.data.username)
  return <SignedIn isAdmin={me.data.is_admin} />
}

/** First-run Setup belongs to the admin alone; a user never sees it, even before setup is done. */
function SignedIn({ isAdmin }: { isAdmin: boolean }) {
  const settings = useSettings()
  // A check that fails after the first keeps the page: only the first look can show an error.
  if (!settings.data)
    return settings.isError ? (
      <Centered>
        <Notice tone="bad">{errorText(settings.error)}</Notice>
      </Centered>
    ) : (
      <Centered>
        <Loading label="Opening Aethertap" />
      </Centered>
    )
  if (!settings.data.values.setup_done && isAdmin) return <Setup />
  return <ShellRouter />
}

/** A data router wraps the shell so pages can block navigation (useBlocker); matching stays in Shell. */
function ShellRouter() {
  const router = useMemo(
    () =>
      createBrowserRouter([
        {
          path: '*',
          // Inside the route, or the router shows its own error page first.
          element: (
            <ErrorBoundary>
              <Shell />
            </ErrorBoundary>
          ),
        },
      ]),
    [],
  )
  return <RouterProvider router={router} />
}

function Shell() {
  useSettledDeck()
  const { pathname } = useLocation()
  return (
    // The folded rail is 64 px, so the mark keeps its 44 px there.
    <SidebarProvider
      defaultOpen={sidebarStartsOpen(window.innerWidth, document.cookie)}
      style={{ '--sidebar-width-icon': '4rem' } as React.CSSProperties}
    >
      <AppSidebar />
      <SidebarInset className="isolate bg-ground">
        <Routes>
          {GROUPS.flatMap((g) => g.entries).map((e) => (
            <Route key={e.to} path={e.to} element={e.page} />
          ))}
          <Route path="/decks/:id" element={<DeckPage />} />
          <Route path="/prints/:id" element={<PrintPage />} />
          {/* The game's table and the setup walk sit outside the sidebar list; the Games page
              links to them. Every game has its own address, and /games/table with no address
              sends the user to the device's working game. */}
          <Route path="/games/new" element={<GameWalk />} />
          <Route path="/games/table/:id?" element={<GameTable />} />
          <Route path="/games/watch/:id" element={<WatchGame />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        {/* Over the page's foot, and over whatever bar a phone has there. */}
        <div className="pointer-events-none sticky bottom-[calc(1rem+var(--under)+var(--edge-bottom))] z-40 mt-auto flex flex-col items-center gap-2 px-4 empty:hidden has-[[role=status]]:pt-4 max-md:bottom-[calc(0.625rem+var(--under)+var(--edge-bottom))] max-md:px-3">
          <OfflineTag floating className="self-end border border-line-strong shadow-overlay md:hidden" />
          {/^\/games\/(table|watch)/.test(pathname) ? null : <AppBehind />}
          <WaitingBar />
        </div>
        <SectionBar />
        {/* A live game's table, played or watched, fills the window and never scrolls. */}
        {/^\/games\/(table|watch)/.test(pathname) ? null : <ToTop />}
      </SidebarInset>
    </SidebarProvider>
  )
}

/** The logo, which goes Home: the mark in full colour beside the wordmark. */
function Brand({ mark, word }: { mark: string; word: string }) {
  return (
    <NavLink
      to="/"
      aria-label="Aethertap, go to Home"
      className="flex min-w-0 items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      <Logo className={cn('shrink-0', mark)} />
      <Wordmark className={word} />
    </NavLink>
  )
}

/** The games to accept or discard behind the Games entry, in orange. Nothing while none wait. */
function WaitingCount({ to, className }: { to: string; className?: string }) {
  const waiting = useWaitingGames().data?.length ?? 0
  const count = to === '/games' ? waiting : 0
  if (count === 0) return null
  return (
    <strong className={cn('font-semibold text-highlight', className)}>
      {count}
      <span className="sr-only"> {count === 1 ? 'game' : 'games'} waiting for you</span>
    </strong>
  )
}

/** On a phone, the five sections at the thumb, on their own pages only: a page under one of them has the
 * foot of the screen for itself. Ticked decks and the keyboard take its place (index.css). */
function SectionBar() {
  const { pathname } = useLocation()
  const sections = GROUPS.flatMap((g) => g.entries)
  if (!sections.some((e) => e.to === pathname)) return null
  return (
    <nav
      data-section-bar
      aria-label="Sections"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface px-1 pb-[var(--edge-bottom)] md:hidden"
    >
      {sections.map((e) => (
        <NavLink
          key={e.to}
          to={e.to}
          end
          className="group flex h-17 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md text-xs font-medium text-ink-dim outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:text-ink"
        >
          <span className="relative grid h-7.5 w-14 place-items-center rounded-full transition-colors group-aria-[current=page]:bg-accent/25 group-aria-[current=page]:text-accent-hi">
            <e.icon aria-hidden className="size-5.25" />
            <WaitingCount
              to={e.to}
              className="absolute -top-1 right-0.5 min-w-4.5 rounded-full bg-highlight px-1 text-center text-2xs leading-4.5 text-ground"
            />
          </span>
          {e.label}
        </NavLink>
      ))}
    </nav>
  )
}

function GroupDivider({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2 px-2 pt-2 pb-1.5 text-2xs tracking-wider text-ink-faint uppercase group-data-[collapsible=icon]:pt-0">
      <span className="h-px grow bg-line" />
      <span className="group-data-[collapsible=icon]:hidden">{name}</span>
      <span className="h-px grow bg-line group-data-[collapsible=icon]:hidden" />
    </div>
  )
}

/** A sidebar entry's size: 40 px tall, 44 where a finger taps, and a 40 px square centred in the folded
 * rail. */
const ENTRY =
  'h-10 gap-3 px-3 pointer-coarse:h-11 [&>svg]:size-4.5 group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:size-10! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0! group-data-[collapsible=icon]:[&>span]:sr-only'

function AppSidebar() {
  const { isMobile, state } = useSidebar()
  const folded = state === 'collapsed'
  const { pathname } = useLocation()
  const signOut = useSignOut()
  const ask = useLeaveAsk(() => signOut.mutate())
  // A phone has the bar at its foot, and Settings holds the rest.
  if (isMobile) return null
  return (
    <>
      <Sidebar collapsible="icon" className="shadow-raised">
        <SidebarHeader className="flex-row items-center justify-between overflow-hidden px-3 pt-[max(1rem,var(--edge-top))] pb-2 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-1 group-data-[collapsible=icon]:px-2">
          <Brand mark="size-11" word="text-[1.5rem] group-data-[collapsible=icon]:hidden" />
          <Tip content={folded ? 'Unfold the sidebar' : 'Fold the sidebar'} side="right" tapThrough>
            <SidebarTrigger className="size-9 text-ink-faint hover:text-ink pointer-coarse:size-11" />
          </Tip>
        </SidebarHeader>
        <SidebarContent>
          {GROUPS.map((g) => (
            <SidebarGroup key={g.name ?? 'top'}>
              {g.name ? <GroupDivider name={g.name} /> : null}
              <SidebarGroupContent>
                <SidebarMenu>
                  {g.entries.map((e) => (
                    <SidebarMenuItem key={e.to}>
                      <NavLink to={e.to} end={e.to === '/'}>
                        {({ isActive: here }) => {
                          const isActive = here || (e.also !== undefined && pathname.startsWith(e.also))
                          return (
                            <SidebarMenuButton
                              isActive={isActive}
                              tooltip={e.label}
                              asChild
                              className={cn(ENTRY, 'relative data-[active=true]:bg-accent/20')}
                            >
                              <span>
                                <e.icon className={isActive ? 'text-accent' : 'text-ink-faint'} />
                                <span>{e.label}</span>
                                <WaitingCount
                                  to={e.to}
                                  className="ml-auto text-sm group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-0.5 group-data-[collapsible=icon]:right-1 group-data-[collapsible=icon]:text-2xs"
                                />
                              </span>
                            </SidebarMenuButton>
                          )
                        }}
                      </NavLink>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <div className="px-5 pb-3 group-data-[collapsible=icon]:flex group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0 empty:hidden max-md:hidden">
          <OfflineTag className="group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:px-2.5 group-data-[collapsible=icon]:text-[length:0]" />
        </div>
        <SidebarFooter className="border-t border-line pb-[calc(0.5rem+var(--edge-bottom))]">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton className={ENTRY} tooltip="Sign out" onClick={ask.ask}>
                <LogOut className="text-ink-faint" />
                <span>Sign out</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <div className="-mr-1 flex items-center justify-between pl-3 text-xs text-ink-faint group-data-[collapsible=icon]:mr-0 group-data-[collapsible=icon]:flex-col-reverse group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:text-2xs">
            <span className="group-data-[collapsible=icon]:hidden">
              <VersionLine />
            </span>
            <span aria-hidden className="hidden group-data-[collapsible=icon]:inline">
              {VERSION}
            </span>
            <UpdateNotice folded={state === 'collapsed'} />
            <Support folded={state === 'collapsed'} />
          </div>
        </SidebarFooter>
      </Sidebar>
      <LeaveAsk ask={ask} />
    </>
  )
}
