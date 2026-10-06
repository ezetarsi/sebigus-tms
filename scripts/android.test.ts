/**
 * La app Android "Rutas Sebigus": lo que tienen que declarar el manifiesto y la configuración para
 * que la cámara, el rastreo y las pruebas anden en un teléfono de verdad. En la PC no hay emulador:
 * esto lo cuida sin compilar (la lógica nativa tiene sus tests en android/app/src/test).
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const leer = (ruta: string) => fs.readFileSync(new URL(`../${ruta}`, import.meta.url), 'utf8')
/** El XML sin comentarios (los comentarios explican y nombran cosas que no están declaradas). */
const sinComentarios = (xml: string) => xml.replace(/<!--[\s\S]*?-->/g, '')
const manifiesto = sinComentarios(leer('android/app/src/main/AndroidManifest.xml'))

describe('manifiesto de la app Android', () => {
  it('la foto del remito abre la cámara: consulta IMAGE_CAPTURE (Android 11+) y no pide el permiso CAMERA', () => {
    const queries = manifiesto.match(/<queries>([\s\S]*?)<\/queries>/)?.[1] ?? ''
    expect(queries).toMatch(/<action\s+android:name="android\.media\.action\.IMAGE_CAPTURE"\s*\/>/)
    // Con CAMERA declarado, Capacitor pide el permiso antes de abrir la cámara y, si se niega, no pasa nada.
    expect(manifiesto).not.toMatch(/uses-permission\s+android:name="android\.permission\.CAMERA"/)
  })
})
