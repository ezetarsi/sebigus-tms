/**
 * Eventos del bus en vivo (/api/vivo). El servidor los publica y la web los escucha con useVivo.
 *
 * Canales:
 *   `plan:<fecha>`  cambios del plan de ese día
 *   `vivo`          ejecución: posiciones y estados de jornadas y paradas
 *   `pedidos`       sincronización con Odoo y destinos
 */

export type EventoPlan =
  /** Alguien cambió el plan: recargarlo si `version` es mayor a la que tengo. */
  | { tipo: 'plan-actualizado'; datos: { planId: number; fecha: string; version: number; por: string } }
  | { tipo: 'plan-optimizando'; datos: { planId: number; por: string } }
  /** Terminó de dibujarse por calle alguna vuelta: pedir /api/planes/:fecha/geometria. */
  | { tipo: 'plan-geometria'; datos: { planId: number; fecha: string; version: number } }

export type EventoVivo =
  | { tipo: 'posicion'; datos: { jornadaId: number; lat: number; lng: number; ts: string; velocidad: number | null; rumbo: number | null; precision: number | null } }
  | { tipo: 'parada'; datos: { jornadaId: number; paradaId: number; estado: string; ts: string } }
  | { tipo: 'jornada'; datos: { jornadaId: number; estado: string; ts: string } }
  | { tipo: 'alerta'; datos: { jornadaId: number; nivel: 'info' | 'atencion' | 'grave'; texto: string; ts: string } }

export type EventoPedidos =
  | { tipo: 'sincronizado'; datos: unknown }
  | { tipo: 'destino-ubicado'; datos: { id: number; lat: number; lng: number; revisar: boolean } }
  | { tipo: 'destino-editado'; datos: unknown }
