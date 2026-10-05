/**
 * Código QR en SVG (uqr, sin dependencias). Un solo <path> con todos los módulos: nítido en
 * pantalla y en papel.
 */
import { useMemo } from 'react'
import { encode } from 'uqr'

export function Qr({ texto, tamano = 160, className }: { texto: string; tamano?: number; className?: string }) {
  const { d, n } = useMemo(() => {
    const qr = encode(texto, { ecc: 'M', border: 2 })
    let camino = ''
    qr.data.forEach((fila, y) =>
      fila.forEach((negro, x) => {
        if (negro) camino += `M${x} ${y}h1v1h-1z`
      }),
    )
    return { d: camino, n: qr.size }
  }, [texto])
  return (
    <svg viewBox={`0 0 ${n} ${n}`} width={tamano} height={tamano} className={className} shapeRendering="crispEdges" role="img" aria-label={`Código QR: ${texto}`}>
      <rect width={n} height={n} fill="#ffffff" />
      <path d={d} fill="#14161d" />
    </svg>
  )
}
