/**
 * Rutas de la web. Cada sección vive en src/pages/<seccion>/ y se carga a demanda.
 * /chofer es la app del chofer (sin usuario: entra con el código de la jornada).
 */
import { lazy, Suspense, type ComponentType } from 'react'
import { Redirect, Route, Switch } from 'wouter'
import { useSesion } from '@/lib/auth'
import { Layout } from '@/shell/Layout'
import { Ingresar } from '@/pages/Ingresar'
import { Cargando } from '@/ui/Estados'

const perezosa = <T,>(cargar: () => Promise<T>, nombre: keyof T) => lazy(async () => ({ default: (await cargar())[nombre] as unknown as ComponentType }))

const Planificar = perezosa(() => import('@/pages/planificar/Planificar'), 'Planificar')
const Vivo = perezosa(() => import('@/pages/vivo/Vivo'), 'Vivo')
const Costos = perezosa(() => import('@/pages/costos/Costos'), 'Costos')
const Destinos = perezosa(() => import('@/pages/destinos/Destinos'), 'Destinos')
const Flota = perezosa(() => import('@/pages/flota/Flota'), 'Flota')
const Configuracion = perezosa(() => import('@/pages/configuracion/Configuracion'), 'Configuracion')
const Chofer = perezosa(() => import('@/pages/chofer/Chofer'), 'Chofer')

function Aplicacion() {
  const { usuario, cargando } = useSesion()
  if (cargando) return <Cargando className="h-full" />
  if (!usuario) return <Ingresar />
  return (
    <Layout>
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
    </Layout>
  )
}

export function App() {
  return (
    <Switch>
      <Route path="/chofer" nest>
        <Suspense fallback={<Cargando className="h-full" />}>
          <Chofer />
        </Suspense>
      </Route>
      <Route>
        <Aplicacion />
      </Route>
    </Switch>
  )
}
