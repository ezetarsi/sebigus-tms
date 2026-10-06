import { describe, expect, it } from 'vitest'
import { cumpleRequisitos } from '@shared/requisitos'
import { codigoHabilidad, habilidadesNormales, habilidadesParaSumar, nombreHabilidad, patentesDe, validarVehiculo, type FormVehiculo } from './vehiculo'

describe('habilidades de un vehículo', () => {
  it('"Entra a Once" es la habilidad \'once\' que piden los destinos (no "entra_once"), y se muestra con su nombre', () => {
    expect(codigoHabilidad('Entra a Once')).toBe('once')
    expect(cumpleRequisitos(['once'], [codigoHabilidad('Entra a Once')])).toBe(true)
    expect(nombreHabilidad('once')).toBe('Entra a Once')
    // Lo guardado antes como 'entra_once' se ve igual (no "Entra once").
    expect(nombreHabilidad('entra_once')).toBe('Entra a Once')
    expect(nombreHabilidad('entra_pompeya')).toBe('Entra pompeya')
  })

  it('lo de antes se normaliza sin repetir, y para sumar no se ofrecen las "No …" de los destinos', () => {
    expect(habilidadesNormales(['entra_once', 'once', 'hidrogrua'])).toEqual(['once', 'hidrogrua'])
    expect(habilidadesParaSumar(['entra_caba', 'no_semi', 'once', 'semi', 'entra_once'], ['entra_once'])).toEqual(['entra_caba', 'semi'])
  })
})

describe('patentesDe (la tarjeta de un vehículo)', () => {
  it('no repite la patente del tractor como semi ni muestra "semi -"', () => {
    expect(patentesDe({ patente: 'AWH238', patenteSemi: 'AWH238', tipo: 'Chasis 10p' })).toBe('AWH238 · Chasis 10p')
    expect(patentesDe({ patente: 'LGG 987', patenteSemi: 'LGG987', tipo: null })).toBe('LGG 987')
    expect(patentesDe({ patente: 'FUM667', patenteSemi: '-', tipo: null })).toBe('FUM667')
    expect(patentesDe({ patente: 'SAO034', patenteSemi: 'DAR202', tipo: null })).toBe('SAO034 · semi DAR202')
    expect(patentesDe({ patente: null, patenteSemi: null, tipo: null })).toBe('Sin patente')
  })
})

describe('validarVehiculo (lo mismo que exige el servidor, con qué revisar)', () => {
  const base: FormVehiculo = { nombre: 'Camion BR 121', capacidadBultos: '', capacidadKg: '', costoServicio: '', pctHoraExtra: '' }
  const generales = { capacidadBultos: 200 }

  it('capacidad 0 no se manda: dice que tiene que ser al menos 1 y que vacía usa la general', () => {
    const r = validarVehiculo({ ...base, capacidadBultos: '0' }, generales)
    expect(r.errores.capacidadBultos).toMatch(/al menos 1 bulto/)
    expect(r.errores.capacidadBultos).toMatch(/general \(200\)/)
    expect(validarVehiculo({ ...base, capacidadKg: '0' }, generales).errores.capacidadKg).toMatch(/al menos 1 kg/)
  })

  it('vacío es "usar el general"; lo escrito a la argentina se lee bien', () => {
    expect(validarVehiculo(base, generales)).toEqual({ valores: { nombre: 'Camion BR 121', capacidadBultos: null, capacidadKg: null, costoServicio: null, pctHoraExtra: null }, errores: {} })
    const r = validarVehiculo({ ...base, capacidadBultos: '1.200', costoServicio: '676.141', pctHoraExtra: '9,5', capacidadKg: '8000' }, generales)
    expect(r.errores).toEqual({})
    expect(r.valores).toMatchObject({ capacidadBultos: 1200, costoServicio: 676141, pctHoraExtra: 9.5, capacidadKg: 8000 })
  })

  it('lo que no es un número, lo negativo, lo que se pasa y el nombre vacío dicen qué arreglar', () => {
    const r = validarVehiculo({ nombre: '  ', capacidadBultos: 'muchos', capacidadKg: '200000', costoServicio: '-5', pctHoraExtra: '120' }, generales)
    expect(Object.keys(r.errores).sort()).toEqual(['capacidadBultos', 'capacidadKg', 'costoServicio', 'nombre', 'pctHoraExtra'])
    expect(r.errores.pctHoraExtra).toMatch(/de 0 a 100/)
  })
})
