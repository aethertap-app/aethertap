/** Put the address bar at Home when signing out on purpose. The shell's router mounts only
 * after sign in and opens where the address says, so a signed-out browser must not keep the last
 * account's page: the next account would open a deck it does not own and see "Not found". An
 * expired session does not call this; it keeps the address so coming back lands where it left off. */
export function openOnHome() {
  window.history.replaceState(null, '', '/')
}

/** Whether the sidebar starts open: from 1280 px up unless this browser last folded it; below,
 * never. */
export function sidebarStartsOpen(width: number, cookie: string): boolean {
  if (width < 1280) return false
  const folded = cookie
    .split(';')
    .map((part) => part.trim())
    .includes('sidebar_state=false')
  return !folded
}
