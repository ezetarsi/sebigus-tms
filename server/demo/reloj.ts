/**
 * El reloj del modo demo. Arranca en la hora de verdad y se puede acelerar (x1, x5, x20) para ver en pocos minutos
 * lo que en la calle pasa en horas: los camiones del simulador avanzan con este reloj y todo lo que depende de
 * "ahora" en la base de la demo (posiciones, latidos, marcas, el seguimiento y sus alertas) también (ctx.reloj).
 *
 * - Acelerado, la demo queda adelantada respecto de la hora de verdad (el desfase): al volver a x1 sigue adelantada y
 *   la web del modo demo dibuja con esa misma hora (src/lib/reloj.ts). "Reiniciar demo" lo vuelve a la hora de verdad.
 * - Se congela cuando nadie mira la demo (`pausar`): los camiones no se teletransportan al volver.
 * - "Camiones en viaje" lo lleva a mano (`fijar`) para adelantar el día desde la citación hasta media mañana.
 */

export const VELOCIDADES = [1, 5, 20] as const
export type Velocidad = (typeof VELOCIDADES)[number]

export type EstadoReloj = {
  /** La hora de la demo (ms) en el instante `real`. */
  ahora: number
  /** La hora de verdad (ms) en que se tomó `ahora`. */
  real: number
  velocidad: Velocidad
  /** Congelado (nadie mira la demo, o el simulador lo está llevando a mano). */
  pausado: boolean
  /** Cuánto está adelantada la demo (ms; negativo = atrasada). */
  desfaseMs: number
}

/** Lo que se guarda en la base de la demo para seguir donde estaba después de un reinicio del servidor. */
export type RelojGuardado = { ahora: number; velocidad: Velocidad }

export class RelojDemo {
  private anclaReal: number
  private anclaDemo: number
  private vel: Velocidad = 1
  private parado = false

  constructor(
    desfaseMs = 0,
    private readonly real: () => number = Date.now,
  ) {
    this.anclaReal = this.real()
    this.anclaDemo = this.anclaReal + desfaseMs
  }

  /** Vuelve a la hora guardada (congelado hasta que alguien mire la demo). */
  static desde(g: RelojGuardado | null | undefined, real: () => number = Date.now): RelojDemo {
    const r = new RelojDemo(0, real)
    if (g && Number.isFinite(g.ahora)) {
      r.anclaDemo = g.ahora
      r.vel = esVelocidad(g.velocidad) ? g.velocidad : 1
    }
    r.parado = true
    return r
  }

  ahoraMs(): number {
    if (this.parado) return this.anclaDemo
    return this.anclaDemo + (this.real() - this.anclaReal) * this.vel
  }

  ahora(): Date {
    return new Date(this.ahoraMs())
  }

  get velocidad(): Velocidad {
    return this.vel
  }

  /** Cambia la velocidad desde este instante (lo que ya pasó, pasó). */
  set velocidad(v: Velocidad) {
    this.reanclar()
    this.vel = v
  }

  get pausado(): boolean {
    return this.parado
  }

  /** Congela la hora de la demo donde está. */
  pausar(): void {
    if (this.parado) return
    this.reanclar()
    this.parado = true
  }

  /** Sigue corriendo desde donde quedó. */
  reanudar(): void {
    if (!this.parado) return
    this.anclaReal = this.real()
    this.parado = false
  }

  /** Pone la demo en esa hora (sigue corriendo o congelada como estaba). */
  fijar(ms: number): void {
    this.anclaReal = this.real()
    this.anclaDemo = ms
  }

  get desfaseMs(): number {
    return this.ahoraMs() - this.real()
  }

  estado(): EstadoReloj {
    const real = this.real()
    const ahora = this.ahoraMs()
    return { ahora, real, velocidad: this.vel, pausado: this.parado, desfaseMs: ahora - real }
  }

  guardado(): RelojGuardado {
    return { ahora: this.ahoraMs(), velocidad: this.vel }
  }

  private reanclar() {
    const ahora = this.ahoraMs()
    this.anclaReal = this.real()
    this.anclaDemo = ahora
  }
}

export const esVelocidad = (v: unknown): v is Velocidad => VELOCIDADES.includes(v as Velocidad)
