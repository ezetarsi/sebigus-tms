/**
 * El GPS de la app Android: cuándo mide y cómo se recupera si el permiso llega después.
 */
import { describe, expect, it, vi } from 'vitest'
import type { MiJornada, OpChofer } from '@shared/chofer'
import { rastreoActivo } from './estado'
import { pasoRastreo, TEXTO_SIN_PERMISO } from './gps'
import type { EstadoRastreo } from './nativo'

function rastreoFalso(permiso: { valor: 'concedido' | 'denegado' | 'preguntar' }) {
  const est = (): EstadoRastreo => ({ activo: false, pendientes: 0, ultimoEnvio: null, ultimaPosicion: null, permiso: permiso.valor })
  return {
    pedirPermisos: vi.fn(async () => ({ ubicacion: permiso.valor })),
    estado: vi.fn(async () => est()),
    iniciar: vi.fn(async () => ({ ...est(), activo: true })),
    detener: vi.fn(async () => est()),
  }
}

const q = { activo: true, api: 'https://tms', token: 'tok', jornadaId: 5 }

describe('GPS de la app: el permiso', () => {
  it('si el chofer no dio el permiso y lo da después desde Ajustes, el reintento prende el GPS (sin volver a preguntar)', async () => {
    const permiso = { valor: 'denegado' as const as 'concedido' | 'denegado' }
    const r = rastreoFalso(permiso)
    // Al tocar Iniciar: el cartel del sistema, y elige "No permitir".
    expect(await pasoRastreo(r, { ...q, pedirPermiso: true })).toEqual({ ok: false, error: TEXTO_SIN_PERMISO })
    expect(r.iniciar).not.toHaveBeenCalled()
    // Reintento mientras sigue sin permiso: no se insiste con el cartel.
    expect(await pasoRastreo(r, { ...q, pedirPermiso: false })).toMatchObject({ ok: false })
    expect(r.pedirPermisos).toHaveBeenCalledTimes(1)
    // Lo prende en Ajustes y vuelve a la app: el reintento lo ve y arranca el servicio.
    permiso.valor = 'concedido'
    expect(await pasoRastreo(r, { ...q, pedirPermiso: false })).toEqual({ ok: true, ultimaPosicion: null })
    expect(r.iniciar).toHaveBeenCalledWith({ api: 'https://tms', token: 'tok', jornadaId: 5, intervaloSeg: 4 })
    expect(r.pedirPermisos).toHaveBeenCalledTimes(1)
  })

  it('si Android no deja prender el servicio (app atrás), queda el error y el próximo intento lo prende', async () => {
    const r = rastreoFalso({ valor: 'concedido' })
    r.iniciar.mockRejectedValueOnce(new Error('startForegroundService() not allowed'))
    const uno = await pasoRastreo(r, { ...q, pedirPermiso: true })
    expect(uno.ok).toBe(false)
    expect(await pasoRastreo(r, { ...q, pedirPermiso: false })).toMatchObject({ ok: true })
  })

  it('sin jornada en curso deja de medir', async () => {
    const r = rastreoFalso({ valor: 'concedido' })
    expect(await pasoRastreo(r, { ...q, activo: false, pedirPermiso: false })).toMatchObject({ ok: true })
    expect(r.detener).toHaveBeenCalledTimes(1)
    expect(r.iniciar).not.toHaveBeenCalled()
  })
})

const jornada = (estado: MiJornada['estado'], fecha = '2026-10-06'): MiJornada => ({ fecha, estado, inicioReal: null }) as MiJornada

describe('GPS: cuándo mide', () => {
  it('sin la jornada cargada (abrir la app sin señal) no decide: no apaga el GPS que venía andando', () => {
    expect(rastreoActivo(null, [], '2026-10-06')).toBeNull()
  })

  it('mide con la jornada en curso y deja de medir al terminar', () => {
    expect(rastreoActivo(jornada('en_curso'), [], '2026-10-06')).toBe(true)
    expect(rastreoActivo(jornada('terminada'), [], '2026-10-06')).toBe(false)
    expect(rastreoActivo(jornada('confirmada'), [], '2026-10-06')).toBe(false)
  })

  it('pasado el día del plan deja de medir aunque falte el "Terminé"', () => {
    expect(rastreoActivo(jornada('en_curso', '2026-10-05'), [], '2026-10-06')).toBe(false)
  })

  it('con la jornada vuelta a borrador sigue midiendo si el chofer ya había arrancado', () => {
    const arranco: OpChofer[] = [{ tipo: 'iniciar', id: 'a', ts: 1 }]
    expect(rastreoActivo(jornada('borrador'), arranco, '2026-10-06')).toBe(true)
    expect(rastreoActivo(jornada('borrador'), [], '2026-10-06')).toBe(false)
    expect(rastreoActivo(jornada('cancelada'), arranco, '2026-10-06')).toBe(false)
  })
})
