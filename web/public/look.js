// Runs before the page is drawn, so it never opens in the other colours. src/lib/look.ts takes over.
{
  let look = null
  try {
    look = localStorage.getItem('look')
  } catch {
    // No storage: the device decides.
  }
  const light = look === 'light' || (look !== 'dark' && !matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.look = light ? 'light' : 'dark'
}
