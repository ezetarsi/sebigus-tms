/**
 * Rutas de la web. Cada sección vive en src/pages/<seccion>/ y se carga a demanda.
 * /chofer es la app del chofer (sin usuario: entra con el código de la jornada).
 *
 * Si el archivo de una sección no carga (hubo un deploy y la pestaña es de antes), la página se
 * recarga sola una vez (lib/recarga); si igual falla, o una pantalla se rompe al dibujarse, queda
 * un aviso con "Recargar" en vez de la pantalla en blanco (shell/AtajaErrores).
 */
import { lazy, Suspense, type ComponentType } from 'react'
import { Redirect, Route, Switch, useLocation } from 'wouter'
import { useSesion } from '@/lib/auth'
import { cargarConRecarga } from '@/lib/recarga'
import { AtajaErrores } from '@/shell/AtajaErrores'
import { Layout } from '@/shell/Layout'
import { ProveedorDemo } from '@/demo/demo'
import { Ingresar } from '@/pages/Ingresar'
import { Cargando } from '@/ui/Estados'

const perezosa = <T,>(cargar: () => Promise<T>, nombre: keyof T) =>
  lazy(async () => ({ default: (await cargarConRecarga(cargar))[nombre] as unknown as ComponentType }))

const Planificar = perezosa(() => import('@/pages/planificar/Planificar'), 'Planificar')
const Vivo = perezosa(() => import('@/pages/vivo/Vivo'), 'Vivo')
const Costos = perezosa(() => import('@/pages/costos/Costos'), 'Costos')
const Destinos = perezosa(() => import('@/pages/destinos/Destinos'), 'Destinos')
const Flota = perezosa(() => import('@/pages/flota/Flota'), 'Flota')
const Configuracion = perezosa(() => import('@/pages/configuracion/Configuracion'), 'Configuracion')
const Chofer = perezosa(() => import('@/pages/chofer/Chofer'), 'Chofer')

function Aplicacion() {
  const { usuario, cargando } = useSesion()
  const [ruta] = useLocation()
  if (cargando) return <Cargando className="h-full" />
  if (!usuario) return <Ingresar />
  return (
    // El modo demo se lee antes de dibujar las pantallas: su "hoy" y su hora valen desde el primer dibujo.
    <ProveedorDemo>
      <Layout>
        {/* Por sección: si una se cortó, ir a otra la vuelve a intentar. */}
        <AtajaErrores key={ruta.split('/')[1] ?? ''}>
          <Suspense fallback={<Cargando className="h-full" />}>
            <Switch>
              <Route path="/planificar" component={Planificar} />
              <Route path="/planificar/:fecha" component={Planificar} />
              <Route path="/vivo" component={Vivo} />
              <Route path="/costos" component={Costos} />
              <Route path="/destinos" component={Destinos} />
              <Route path="/flota" component={Flota} />
              <Route path="/configuracion" component={Configuracion} />
              <Route>
                <Redirect to="/planificar" />
              </Route>
            </Switch>
          </Suspense>
        </AtajaErrores>
      </Layout>
    </ProveedorDemo>
  )
}

export function App() {
  return (
    <Switch>
      <Route path="/chofer" nest>
        <AtajaErrores>
          <Suspense fallback={<Cargando className="h-full" />}>
            <Chofer />
          </Suspense>
        </AtajaErrores>
      </Route>
      <Route>
        <Aplicacion />
      </Route>
    </Switch>
  )
}
