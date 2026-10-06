import '@fontsource-variable/inter'
import '@fontsource-variable/montserrat'
import './styles.css'
import * as Tooltip from '@radix-ui/react-tooltip'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { App } from './App'
import { ProveedorSesion } from './lib/auth'
import { escucharErroresDeCarga } from './lib/recarga'
import { reflejarTemaMapa, useTema } from './lib/tema'
import { Confirmaciones } from './ui/Dialogo'

// Una pestaña de antes de un deploy que no encuentra un archivo de la versión vieja: se recarga una vez.
escucharErroresDeCarga()
// El vidrio de los paneles se ajusta al tema del mapa que tiene abajo.
reflejarTemaMapa()

/** Los avisos con el tema del TMS (no el del sistema operativo). */
function Avisos() {
  const tema = useTema()
  return <Toaster position="bottom-center" theme={tema} richColors closeButton toastOptions={{ style: { fontFamily: 'var(--font-sans)' } }} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Tooltip.Provider>
      <ProveedorSesion>
        <App />
      </ProveedorSesion>
      <Avisos />
      <Confirmaciones />
    </Tooltip.Provider>
  </StrictMode>,
)
