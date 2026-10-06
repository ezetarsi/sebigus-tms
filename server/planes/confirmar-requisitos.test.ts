import { describe, expect, it } from 'vitest'
import { evaluarJornada } from '../../shared/optimizador/evaluar'
import { jornadaPrueba } from '../../shared/optimizador/problemas-prueba'
import type { JornadaOpt, ParadaOpt } from '../../shared/optimizador/tipos'
import type { PlanDia } from '../../shared/planes/tipos'
import { validarPlan } from './confirmar'

/** Lo mínimo de un día para validar: un camión, un destino que pide `requiere`. */
function dia(habilidades: string[], requiere: string[]) {
  const opt: JornadaOpt = jornadaPrueba('1', { habilidades })
  const destino = { id: 7, nombre: 'Expreso Pompeya', ventanas: [], requiere, geoRevisar: false }
  const dto = {
    plan: { estado: 'borrador' },
    jornadas: [{ id: 1, vehiculo: { nombre: 'Camión 1' }, capacidadBultos: 200, vueltasMax: 2, pagasMin: 480, opt }],
    destinos: [destino],
  } as unknown as PlanDia
  const parada: ParadaOpt = { id: '7', nodo: 1, bultos: 10, atencionMin: 15, ventanas: [], requiere, prioridad: 1 }
  const plan = evaluarJornada({ matriz: { duracion: [[0, 600], [600, 0]], distancia: [[0, 5000], [5000, 0]] }, trafico: [] }, opt, [[parada]])
  return validarPlan(dto, [{ jornadaId: 1, vueltas: [[{ destinoId: 7, fija: false, ordenFijo: false }]] }], new Map([[1, plan]]))
}

describe('confirmar: lo que pide el destino', () => {
  it('"no entra semi" se confirma con un camión que no es semi y se frena con uno que sí', () => {
    expect(dia(['entra_caba'], ['no_semi']).errores).toEqual([])
    expect(dia(['semi'], ['no_semi']).errores).toEqual(['Camión 1 no puede ir a Expreso Pompeya: "No entra semi".'])
    // Los de siempre: lo tiene que tener.
    expect(dia(['hidrogrua'], ['hidrogrua']).errores).toEqual([])
    expect(dia([], ['hidrogrua']).errores).toEqual(['Camión 1 no puede ir a Expreso Pompeya: "Con hidrogrúa".'])
    // Dice sólo lo que no cumple, con el nombre que se ve en Destinos.
    expect(dia(['semi', 'entra_caba'], ['entra_caba', 'no_semi', 'rampa']).errores).toEqual(['Camión 1 no puede ir a Expreso Pompeya: "No entra semi", "Con rampa".'])
  })
})
