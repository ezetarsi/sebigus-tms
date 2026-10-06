/**
 * Un importe como lo escribe el analista: "$ 680.000", "680.000,50", "680000". Vacío = null (borrar
 * lo cargado). Lo que no se entiende ("680 mil", "abc") = undefined: no se guarda, se avisa.
 */
export function leerImporte(texto: string): number | null | undefined {
  const t = texto.replace(/\$/g, '').replace(/[\s ]/g, '')
  if (t === '') return null
  // Punto de miles y coma decimal (como se ve en pantalla), o el número pelado.
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(t)) return undefined
  const n = Number(t.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? n : undefined
}
