package ar.com.sebigus.tms

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/**
 * Los avisos que el chofer tiene que ver aunque no tenga la app abierta: que el código venció, que se
 * dejó de registrar porque cerró el día, o que hay que abrir la app para retomar el recorrido. A
 * diferencia del aviso fijo del servicio, éstos se pueden deslizar y se van al tocarlos (abren la app).
 */
object Avisos {
    private const val CANAL = "avisos"
    private const val ALERTA = 4712

    private fun manager(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun crearCanal(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val canal = NotificationChannel(CANAL, "Avisos del recorrido", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Cuando la app deja de registrar el recorrido y hace falta que hagas algo."
        }
        manager(ctx).createNotificationChannel(canal)
    }

    fun alerta(ctx: Context, titulo: String, texto: String) {
        crearCanal(ctx)
        val abrir = PendingIntent.getActivity(
            ctx,
            1,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(ctx, CANAL)
            .setSmallIcon(R.drawable.ic_stat_recorrido)
            .setContentTitle(titulo)
            .setContentText(texto)
            .setStyle(NotificationCompat.BigTextStyle().bigText(texto))
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(abrir)
            .build()
        runCatching { manager(ctx).notify(ALERTA, n) }
    }

    fun quitar(ctx: Context) {
        runCatching { manager(ctx).cancel(ALERTA) }
    }

    fun codigoVencido(ctx: Context, pendientes: Int) = alerta(
        ctx,
        "Rutas Sebigus · tu código venció",
        "Logística dejó de ver por dónde vas. Abrí la app y volvé a ingresar el código de la jornada" +
            if (pendientes > 0) ": los $pendientes puntos guardados en el teléfono se mandan solos." else ".",
    )

    fun retomar(ctx: Context) = alerta(
        ctx,
        "Rutas Sebigus · tu recorrido está en pausa",
        "Logística dejó de ver por dónde vas (se reinició el teléfono, se actualizó la app o Android la cerró). Tocá acá para seguir registrando tu recorrido.",
    )

    fun finDelDia(ctx: Context) = alerta(
        ctx,
        "Rutas Sebigus · dejamos de registrar tu recorrido",
        "Ya cerró el día de la jornada. Si terminaste, abrí la app y tocá Terminé.",
    )
}
