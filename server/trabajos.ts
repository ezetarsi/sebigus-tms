/**
 * Lo que está corriendo cuando el servidor se apaga (deploy, `systemctl restart`, cambiar una variable).
 *
 * - Los PEDIDOS en curso: confirmar un plan escribe en Odoo y recién después guarda el id de cada
 *   citación. Si la base se cierra en el medio, la citación queda creada en Odoo sin su id en el
 *   TMS y al confirmar de nuevo se crea otra. Se esperan antes de cerrar la base.
 * - Los TRABAJOS en segundo plano (leer Odoo, ubicar destinos, importar la historia, estimar
 *   regresos, dibujar las vueltas, avisarle a Odoo lo que marcó el chofer): se lanzan sin esperar
 *   la respuesta, así que también se anotan acá para esperarlos. Los largos (geocodificar uno por
 *   uno) miran `cerrando` y cortan entre un paso y el siguiente.
 *
 * Todo con tope: el servidor espera lo razonable y después cierra igual (systemd no espera para siempre).
 */
import type { Logger } from './log'

/** Espera a que el conjunto quede vacío (incluidos los que se suman mientras tanto), hasta `hasta`. Devuelve cuántos quedaron. */
async function vaciar(conjunto: Set<Promise<void>>, hasta: number): Promise<number> {
  while (conjunto.size) {
    const falta = hasta - Date.now()
    if (falta <= 0) break
    let t: NodeJS.Timeout | undefined
    await Promise.race([Promise.allSettled([...conjunto]), new Promise<void>((ok) => (t = setTimeout(ok, falta)))]).finally(() => clearTimeout(t))
  }
  return conjunto.size
}

export class Trabajos {
  private readonly pedidos = new Set<Promise<void>>()
  private readonly enSegundoPlano = new Set<Promise<void>>()
  private readonly alApagar = new Set<() => void>()
  private apagando = false

  constructor(private readonly log: Logger) {}

  /** true desde que el servidor empezó a apagarse: no se empieza nada nuevo y lo largo corta en el próximo paso. */
  get cerrando(): boolean {
    return this.apagando
  }

  cerrar(): void {
    this.apagando = true
    // Los vigilantes (intervalos) se paran: si no, quedan andando contra una base cerrada (la de la demo se cierra y se
    // vuelve a abrir al reiniciarla).
    for (const parar of this.alApagar) {
      try {
        parar()
      } catch (err) {
        this.log.error('Parando un trabajo periódico', err)
      }
    }
    this.alApagar.clear()
  }

  /** Lo que hay que parar al apagarse (un setInterval, un vigilante). Si ya se está apagando, lo para enseguida. */
  alCerrar(parar: () => void): void {
    if (this.apagando) parar()
    else this.alApagar.add(parar)
  }

  /** Anota un pedido HTTP mientras su handler corre (aunque el cliente ya se haya ido). */
  atender<T>(handler: () => Promise<T>): Promise<T> {
    const p = handler()
    const t = p.then(
      () => undefined,
      () => undefined,
    )
    this.pedidos.add(t)
    void t.finally(() => this.pedidos.delete(t))
    return p
  }

  /** Anota un trabajo en segundo plano; si falla, va al log (nunca queda una promesa rechazada sin manejar). */
  lanzar(que: string, p: Promise<unknown>): void {
    const t = p.then(
      () => undefined,
      (err) => this.log.error(que, err),
    )
    this.enSegundoPlano.add(t)
    void t.finally(() => this.enSegundoPlano.delete(t))
  }

  get cuantos(): { pedidos: number; trabajos: number } {
    return { pedidos: this.pedidos.size, trabajos: this.enSegundoPlano.size }
  }

  /** Espera los pedidos en curso hasta `hasta` (epoch en ms). Devuelve cuántos quedaron sin terminar. */
  esperarPedidos(hasta: number): Promise<number> {
    return vaciar(this.pedidos, hasta)
  }

  /** Espera los trabajos en segundo plano (y los que esos lancen) hasta `hasta`. Devuelve cuántos quedaron. */
  esperarTrabajos(hasta: number): Promise<number> {
    return vaciar(this.enSegundoPlano, hasta)
  }
}

/**
 * Lanza un trabajo sin esperarlo, anotado para que el servidor lo espere al apagarse. Reemplaza al
 * `void tarea().catch(log)`: con un contexto de prueba sin registro, se comporta igual que eso.
 */
export function enSegundoPlano(ctx: { trabajos?: Trabajos; log: Logger }, que: string, p: Promise<unknown>): void {
  if (ctx.trabajos) ctx.trabajos.lanzar(que, p)
  else void p.catch((err) => ctx.log.error(que, err))
}

/** El servidor se está apagando: un trabajo largo deja para la próxima lo que le falta. */
export function seEstaCerrando(ctx: { trabajos?: Trabajos }): boolean {
  return ctx.trabajos?.cerrando ?? false
}

/**
 * Una sola corrida a la vez por base: si ya hay una en curso con esa clave (la base del contexto), se devuelve ésa.
 * La base real y la del modo demo (server/demo) no se esperan ni se mezclan entre sí.
 */
export function unaPorBase<T>(enCurso: WeakMap<object, Promise<T>>, clave: object, hacer: () => Promise<T>): Promise<T> {
  const ya = enCurso.get(clave)
  if (ya) return ya
  const p = hacer().finally(() => {
    if (enCurso.get(clave) === p) enCurso.delete(clave)
  })
  enCurso.set(clave, p)
  return p
}
