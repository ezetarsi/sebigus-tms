/**
 * Minutos del día (desde la medianoche de Buenos Aires) ↔ "HH:MM", y la fecha de hoy en Buenos Aires.
 */

export const ZONA_HORARIA = 'America/Argentina/Buenos_Aires'

/** 435 → "07:15". Pasada la medianoche sigue contando (1500 → "25:00"), que es lo honesto en un plan. */
export function hhmm(min: number): string {
  if (!Number.isFinite(min)) return '--:--'
  const total = Math.round(min)
  const h = Math.floor(total / 60)
  const m = total - h * 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** "7:15" o "07:15" → 435. Inválido → null. */
export function deHhmm(texto: string): number | null {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(texto)
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 47 || mi > 59) return null
  return h * 60 + mi
}

/** Odoo guarda las horas como float (7.25 = 7:15). */
export function deHoraOdoo(h: number | null | undefined): number | null {
  if (h == null || !Number.isFinite(h)) return null
  return Math.round(h * 60)
}

export function aHoraOdoo(min: number): number {
  return Math.round((min / 60) * 10000) / 10000
}

/** Duración legible: 95 → "1 h 35 min", 40 → "40 min". */
export function duracion(min: number): string {
  const total = Math.max(0, Math.round(min))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (!h) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}

/** "2026-10-05" de un Date en Buenos Aires. */
export function fechaBA(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

/** Minuto del día en Buenos Aires de un instante. */
export function minutoBA(d: Date = new Date()): number {
  const partes = new Intl.DateTimeFormat('en-GB', { timeZone: ZONA_HORARIA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d)
  const h = Number(partes.find((p) => p.type === 'hour')?.value ?? 0)
  const m = Number(partes.find((p) => p.type === 'minute')?.value ?? 0)
  return h * 60 + m
}

/** Instante UTC de un minuto del día de una fecha de Buenos Aires (UTC−3 todo el año: Argentina no usa horario de verano). */
export function instanteBA(fecha: string, min: number): Date {
  const [y, mo, d] = fecha.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1, d, 3, 0, 0) + min * 60_000)
}
