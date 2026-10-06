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

  it('lo que quedó en el teléfono después de Terminé sale solo: el vaciado agendado está declarado y sobrevive a un reinicio', () => {
    const job = manifiesto.match(/<service\s[^>]*android:name="\.VaciadoJob"[^>]*>/)?.[0] ?? ''
    expect(job).toContain('android:permission="android.permission.BIND_JOB_SERVICE"')
    expect(job).toContain('android:exported="false"')
    // setPersisted(true) sin este permiso tira una excepción y el vaciado nunca se agenda.
    expect(manifiesto).toMatch(/uses-permission\s+android:name="android\.permission\.RECEIVE_BOOT_COMPLETED"/)
  })

  it('si el teléfono se reinicia o se actualiza la app en plena jornada, el recorrido se retoma (o se avisa)', () => {
    const receptor = manifiesto.match(/<receiver\s[^>]*android:name="\.ArranqueReceptor"[^>]*>([\s\S]*?)<\/receiver>/)?.[1] ?? ''
    expect(receptor).toContain('android.intent.action.BOOT_COMPLETED')
    expect(receptor).toContain('android.intent.action.MY_PACKAGE_REPLACED')
    expect(manifiesto).toMatch(/uses-permission\s+android:name="android\.permission\.RECEIVE_BOOT_COMPLETED"/)
  })
})
