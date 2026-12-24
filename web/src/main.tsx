import '@fontsource-variable/geist'
import '@fontsource/barlow-condensed/latin-700.css'
import './index.css'

import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from '@/app'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { queryClient } from '@/lib/api'
import { openApp } from '@/lib/app'
import { followApp } from '@/lib/app-sync'
import { openLook } from '@/lib/look'
import { NeedsServer } from '@/screens/connect'
import { ErrorBoundary } from '@/screens/error'

const root = document.getElementById('root')
if (!root) throw new Error('No root element')

// In the Android app the page asks the app how things stand before it draws; a browser goes straight on.
openLook()
await openApp()
followApp()

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        <ErrorBoundary>
          <NeedsServer>
            <App />
          </NeedsServer>
        </ErrorBoundary>
        <Toaster
          position="bottom-right"
          offset={{ bottom: 'calc(1.5rem + var(--foot) + var(--edge-bottom))' }}
          mobileOffset={{ bottom: 'calc(0.75rem + var(--foot) + var(--edge-bottom))' }}
        />
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
)
