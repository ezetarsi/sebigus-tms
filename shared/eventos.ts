/**
 * Eventos del bus en vivo (/api/vivo). El servidor los publica y la web los escucha con useVivo.
 *
 * Canales:
 *   `plan:<fecha>`  cambios del plan de ese día
 *   `vivo`          ejecución: posiciones y estados de jornadas y paradas
 *   `pedidos`       sincronización con Odoo, destinos y el depósito
 *   `costos`        historia de Odoo importada, regresos estimados, una jornada con costos cargados
 */

export type EventoPlan =
  /** Alguien cambió el plan: recargarlo si `version` es mayor a la que tengo. */
  | { tipo: 'plan-actualizado'; datos: { planId: number; fecha: string; version: number; por: string } }
  | { tipo: 'plan-optimizando'; datos: { planId: number; por: string } }
  /** Terminó de dibujarse por calle alguna vuelta: pedir /api/planes/:fecha/geometria. */
  | { tipo: 'plan-geometria'; datos: { planId: number; fecha: string; version: number } }

export type EventoVivo =
  /** La posición nueva del camión: la del rastreador GPS (`fuente: 'rastreador'`, con su nombre) o la del teléfono (sin `fuente`). */
  | { tipo: 'posicion'; datos: { jornadaId: number; lat: number; lng: number; ts: string; velocidad: number | null; rumbo: number | null; precision: number | null; bateria?: number | null; fuente?: 'rastreador' | 'telefono'; rastreador?: string } }
  | { tipo: 'parada'; datos: { jornadaId: number; paradaId: number; estado: string; ts: string } }
  | { tipo: 'jornada'; datos: { jornadaId: number; estado: string; ts: string } }
  | { tipo: 'alerta'; datos: { jornadaId: number; nivel: 'info' | 'atencion' | 'grave'; texto: string; ts: string } }

export type EventoCostos =
  | { tipo: 'historia-importada'; datos: unknown }
  | { tipo: 'regresos-estimados'; datos: { jornadas: number } }
  | { tipo: 'jornada-actualizada'; datos: { id: number } }

export type EventoPedidos =
  | { tipo: 'sincronizado'; datos: unknown }
  | { tipo: 'destino-ubicado'; datos: { id: number; lat: number; lng: number; revisar: boolean } }
  | { tipo: 'destino-editado'; datos: unknown }
  /** Se editó el depósito (Configuración): si se movió, cambian la matriz, el dibujo y las ETAs del plan. */
  | { tipo: 'deposito-editado'; datos: { id: number; lat: number; lng: number } }
  /** Cambió la zona de reparto (Configuración): cambian los destinos fuera de zona. */
  | { tipo: 'zona-cambiada'; datos: { fuera: number } }
  /** El WMS avisó que estos pedidos están (o ya no están) listos para despachar. */
  | { tipo: 'remitos-listos'; datos: { ids: number[]; listo: boolean } }
