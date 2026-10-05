/** Tiempos del optimizador en problemas sintéticos (la tabla de docs/optimizador.md): npx tsx scripts/rendimiento-optimizador.ts */
import { optimizar, optimizarOrden } from '../shared/optimizador/optimizar'
import { problemaPrueba } from '../shared/optimizador/problemas-prueba'
for (const [n, J] of [[10, 2], [20, 3], [40, 4], [60, 5], [80, 6], [150, 8]] as const) {
  const fila: string[] = []
  for (const citada of [true, false]) {
    const ms: number[] = []
    let it = 0
    for (const semilla of [1, 2, 3]) {
      const p = problemaPrueba({ paradas: n, jornadas: J, semilla, conVentanas: 0.2, bultos: [5, 30], radioKm: 15, jornada: { citada, vueltasMax: 3 }, tiempoLimiteMs: 3000 })
      const s = optimizar(p)
      ms.push(s.ms)
      it = s.iteraciones
    }
    fila.push(`${citada ? 'citadas' : 'sin citar'}: ${Math.round(ms.reduce((a, b) => a + b) / ms.length)} ms (máx ${Math.max(...ms)}), ${it} it`)
  }
  console.log(`${n} paradas × ${J} jornadas | ${fila.join(' | ')}`)
}
// optimizarOrden de una jornada de 20 paradas en 2 vueltas y de 8 en una
const p = problemaPrueba({ paradas: 20, jornadas: 1, semilla: 5, tiempoLimiteMs: 3000 })
const ids = p.paradas.map((x) => x.id)
let t = Date.now()
optimizarOrden(p, { jornadaId: 'j1', vueltas: [ids.slice(0, 10), ids.slice(10)] })
console.log('optimizarOrden 2 vueltas de 10:', Date.now() - t, 'ms')
t = Date.now()
optimizarOrden(p, { jornadaId: 'j1', vueltas: [ids.slice(0, 8)] })
console.log('optimizarOrden 1 vuelta de 8 (todas las permutaciones):', Date.now() - t, 'ms')
