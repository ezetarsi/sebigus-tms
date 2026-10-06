/**
 * La app Android "Rutas Sebigus": lo que tienen que declarar el manifiesto y la configuración para
 * que la cámara, el rastreo y las pruebas anden en un teléfono de verdad. En la PC no hay emulador:
 * esto lo cuida sin compilar (la lógica nativa tiene sus tests en android/app/src/test).
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizarServidor } from '../src/pages/chofer/conexion'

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

describe('servidor de desarrollo (http) desde el diálogo "Servidor"', () => {
  afterEach(() => {
    delete process.env.RUTAS_SEBIGUS_DEBUG
    vi.resetModules()
  })

  it('el APK debug permite http; el de release sigue sólo con https', () => {
    const debug = sinComentarios(leer('android/app/src/debug/AndroidManifest.xml'))
    expect(debug).toMatch(/android:networkSecurityConfig="@xml\/red_debug"/)
    expect(sinComentarios(leer('android/app/src/debug/res/xml/red_debug.xml'))).toMatch(/cleartextTrafficPermitted="true"/)
    expect(manifiesto).not.toMatch(/usesCleartextTraffic="true"|networkSecurityConfig/)
    expect(fs.existsSync(new URL('../android/app/src/main/res/xml/red_debug.xml', import.meta.url))).toBe(false)
  })

  it('contenido mixto (https://localhost → http://) sólo al sincronizar el APK debug', async () => {
    const { default: release } = await import('../capacitor.config')
    expect(release.android?.allowMixedContent).toBe(false)
    vi.resetModules()
    process.env.RUTAS_SEBIGUS_DEBUG = '1'
    const { default: debug } = await import('../capacitor.config')
    expect(debug.android?.allowMixedContent).toBe(true)
    expect(leer('scripts/android-build.sh')).toMatch(/RUTAS_SEBIGUS_DEBUG="\$\(\[ "\$TIPO" = debug \] && echo 1 \|\| echo 0\)" npx cap sync android/)
  })

  it('una dirección sin esquema va con https:// (no relativa a https://localhost)', () => {
    expect(normalizarServidor(' 192.168.0.10:8799/ ')).toBe('https://192.168.0.10:8799')
    expect(normalizarServidor('http://192.168.0.10:8799')).toBe('http://192.168.0.10:8799')
    expect(normalizarServidor('https://tms.sebigus.com.ar/')).toBe('https://tms.sebigus.com.ar')
  })
})
