import '@fontsource-variable/inter'
import '@fontsource-variable/montserrat'
import './styles.css'
import * as Tooltip from '@radix-ui/react-tooltip'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { App } from './App'
import { ProveedorSesion } from './lib/auth'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Tooltip.Provider>
      <ProveedorSesion>
        <App />
      </ProveedorSesion>
      <Toaster position="bottom-center" theme="system" richColors closeButton toastOptions={{ style: { fontFamily: 'var(--font-sans)' } }} />
    </Tooltip.Provider>
  </StrictMode>,
)
