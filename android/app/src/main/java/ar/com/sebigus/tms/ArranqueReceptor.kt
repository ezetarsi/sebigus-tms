package ar.com.sebigus.tms

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat

/**
 * El teléfono se reinició (o se actualizó la app) en plena jornada: el servicio de GPS no vuelve solo
 * (START_STICKY no cubre esto) y el aviso fijo desapareció, así que el chofer no se entera de que se
 * cortó el registro.
 *
 *  - Hasta Android 10 se vuelve a prender solo.
 *  - Desde Android 11 un servicio de ubicación prendido desde atrás no recibe el GPS (y en 14+ ni
 *    siquiera arranca) con el permiso "mientras se usa la app": se avisa con una notificación que, al
 *    tocarla, abre la app y el GPS arranca con la app adelante.
 *
 * Lo que había quedado guardado sin mandar sale con el vaciado agendado.
 */
class ArranqueReceptor : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val c = ConfigRastreo.leer(ctx)
        if (Politica.hayQueRetomar(c?.activo == true, c?.hasta ?: 0L, System.currentTimeMillis())) {
            val permiso = Politica.puedeMedir(concedido(ctx, Manifest.permission.ACCESS_FINE_LOCATION), concedido(ctx, Manifest.permission.ACCESS_COARSE_LOCATION))
            val prendido = Politica.retomaSolo(Build.VERSION.SDK_INT, permiso) &&
                runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, RastreoServicio::class.java)) }.isSuccess
            if (!prendido) Avisos.retomar(ctx)
        }
        if (runCatching { PosicionesDb(ctx).use { it.contarTodo() } }.getOrDefault(0) > 0) VaciadoJob.programar(ctx)
    }

    private fun concedido(ctx: Context, permiso: String) = ContextCompat.checkSelfPermission(ctx, permiso) == PackageManager.PERMISSION_GRANTED
}
