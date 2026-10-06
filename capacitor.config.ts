import type { CapacitorConfig } from '@capacitor/cli'

/**
 * App Android "Rutas Sebigus" (la app del chofer). A diferencia del ERP de Walden, acá la web VA
 * EMPAQUETADA en el APK (dist/, servida desde https://localhost): el chofer abre la app sin señal y ve
 * su ruta. La web arranca en /chofer y habla con la API de https://tms.sebigus.com.ar (se puede
 * cambiar desde la pantalla del código, ícono del servidor), que tiene CORS para https://localhost en
 * /api/chofer/*.
 *
 * Lo nativo:
 *  - Rastreo (plugin propio, Kotlin): GPS en segundo plano con un servicio en primer plano y
 *    FusedLocationProvider; guarda las posiciones en el teléfono y las manda en lotes con el token
 *    del dispositivo aunque el WebView esté dormido. Ver android/app/src/main/java/ar/com/sebigus/tms.
 *  - Cámara: el <input type="file" capture="environment"> de la web abre la app de cámara del
 *    teléfono (lo resuelve el WebView de Capacitor con su FileProvider). El manifiesto declara la
 *    consulta de IMAGE_CAPTURE (Android 11+) y NO el permiso CAMERA, que no hace falta.
 *
 * Compilar: bash scripts/android-build.sh (APK debug; release si está la keystore en C:\tms-keys).
 *
 * Servidor de desarrollo (http): sólo el APK debug lo permite. El build script sincroniza con
 * RUTAS_SEBIGUS_DEBUG=1, que habilita el contenido mixto (la web corre en https://localhost y un fetch a
 * http:// se bloquearía), y android/app/src/debug permite el http sin cifrar. El release, sólo https.
 */
const debug = process.env.RUTAS_SEBIGUS_DEBUG === '1'

const config: CapacitorConfig = {
  appId: 'ar.com.sebigus.tms',
  appName: 'Rutas Sebigus',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    appStartPath: '/chofer',
  },
  android: {
    // La web sabe que está en la app (y con qué versión) por el user agent.
    appendUserAgent: 'RutasSebigus/0.2.0',
    backgroundColor: '#f6f2ec',
    allowMixedContent: debug,
  },
}

export default config
