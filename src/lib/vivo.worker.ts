/**
 * En vivo compartido por TODAS las pestañas del TMS de este navegador (SharedWorker): una sola conexión a
 * /api/vivo con los canales que piden entre todas. Cada pestaña le dice qué canales quiere (cuando cambia
 * y cada 30 s, para que se sepa que sigue ahí) y recibe sólo lo suyo. Lo arma src/lib/vivo.ts; si el
 * navegador no tiene SharedWorker (la app de Android, algún Safari viejo), cada pestaña usa una propia.
 *
 * Con HTTP/1.1 el navegador abre a lo sumo 6 conexiones por servidor para todas las pestañas: con una por
 * pestaña, a la sexta pestaña lo demás quedaba en "Cargando…". Así es una sola, abra las que abra.
 */
import { conectarVivo, crearCentralVivo, crearConcentrador, type PedidoVivo, type SaludoWorker } from './vivoNucleo'

const central = crearCentralVivo({ conectar: conectarVivo })
const conectarPestana = crearConcentrador(central)

// Los tipos del worker compartido no están en la librería DOM del proyecto: lo justo para escuchar `connect`.
const ambito = self as unknown as { onconnect: ((ev: MessageEvent) => void) | null; __tmsVivo?: unknown }

// Para mirar desde la consola del worker (chrome://inspect/#workers): __tmsVivo.estado()
ambito.__tmsVivo = { estado: () => ({ ...central.estado(), pestanas: conectarPestana.pestanas() }) }

/** Hay navegadores con SharedWorker pero sin EventSource adentro (Safari): ahí cada pestaña abre la suya. */
const puede = typeof EventSource !== 'undefined'

ambito.onconnect = (ev) => {
  const puerto = ev.ports[0]
  // Lo primero: "arranqué" (y si puedo). Sin este saludo la pestaña, al rato, usa una conexión propia.
  puerto.postMessage({ t: 'listo', puede } satisfies SaludoWorker)
  if (puede) {
    const pestana = conectarPestana((m) => puerto.postMessage(m))
    puerto.onmessage = (m: MessageEvent<PedidoVivo>) => pestana.recibir(m.data)
  }
  puerto.start()
}
