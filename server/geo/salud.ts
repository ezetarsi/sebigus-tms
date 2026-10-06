/**
 * Si al mapa vial (OSRM) se le puede preguntar. Hay una sola por motor (la tiene MotorOsrm) y la
 * comparten, sin enterarse, todos los que le piden algo: la matriz del planificador, el dibujo por
 * calle, el regreso de Costos y En vivo.
 *
 * Cuando OSRM no responde (red, timeout, 5xx, 429) queda "caído": por un rato nadie le pregunta (se
 * estima directo, sin esperar su timeout de 60 s en cada pedido) y, pasada la pausa, el próximo pedido
 * lo prueba con un pedido chico. Ese pedido espera la prueba un momento como mucho: si OSRM volvió,
 * contesta enseguida; si sigue colgado, la prueba sigue de fondo sin que nadie la espere (ni se lance
 * otra) y el pedido sale estimado.
 *
 * Un rechazo de OSRM (NoRoute, NoSegment, TooBig…) no es una caída: respondió.
 */
import type { LatLng } from './tipos'

/** Después de que el motor no respondió, cuánto se estima sin volver a probarlo. */
export const PAUSA_MS = 30_000

/** Cuánto espera un pedido la prueba que él mismo lanzó. */
const ESPERA_PRUEBA_MS = 1500

export class SaludMotor {
  private caido = false
  private proxima = 0
  private prueba: Promise<void> | null = null

  constructor(
    /** Un pedido chico al motor con estos puntos: se resuelve si respondió, falla si no. */
    private readonly probar: (puntos: LatLng[]) => Promise<unknown>,
    private readonly opciones: { pausaTrasFalloMs?: number; esperaPruebaMs?: number } = {},
  ) {}

  /** ¿Se le puede preguntar? Si está caído y ya pasó la pausa, lo prueba (con los dos primeros puntos). */
  async disponible(puntos: LatLng[]): Promise<boolean> {
    if (!this.caido) return true
    if (this.prueba || Date.now() < this.proxima || !puntos.length) return false
    const prueba = this.lanzarPrueba(puntos.slice(0, 2))
    let espera: ReturnType<typeof setTimeout> | undefined
    await Promise.race([prueba, new Promise<void>((listo) => (espera = setTimeout(listo, this.opciones.esperaPruebaMs ?? ESPERA_PRUEBA_MS)))])
    clearTimeout(espera)
    return !this.caido
  }

  /** No respondió: por un rato no se le pregunta. */
  fallo(): void {
    this.caido = true
    this.proxima = Date.now() + (this.opciones.pausaTrasFalloMs ?? PAUSA_MS)
  }

  /** Respondió (aunque sea para rechazar un pedido): anda. */
  respondio(): void {
    this.caido = false
  }

  /** La prueba de fondo en curso, si hay (para las pruebas). */
  esperarPrueba(): Promise<void> {
    return this.prueba ?? Promise.resolve()
  }

  private lanzarPrueba(puntos: LatLng[]): Promise<void> {
    const p = this.probar(puntos)
      .then(
        () => this.respondio(),
        () => this.fallo(),
      )
      .finally(() => {
        if (this.prueba === p) this.prueba = null
      })
    this.prueba = p
    return p
  }
}
