package ar.com.sebigus.tms

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import kotlin.concurrent.thread

/**
 * Manda lo que quedó en el teléfono cuando ya no hay servicio de GPS que lo mande: después de Terminé
 * sin señal, de "Entrar con otro código", o lo de una jornada anterior. Lo agenda el sistema
 * (JobScheduler) para cuando haya red, sobrevive a que Android cierre la app y a un reinicio del
 * teléfono, y se reintenta solo (cada vez más espaciado) hasta vaciar la cola.
 */
class VaciadoJob : JobService() {

    companion object {
        private const val ID = 4720
        private const val REINTENTO_MS = 30_000L

        /** Puntos de hace más de esto ya no los acepta ningún token (vencen a las 36 h). */
        const val GUARDAR_MS = 3L * 24 * 60 * 60 * 1000

        /**
         * Agenda el vaciado para cuando haya red. Si ya estaba agendado se deja (reagendar uno que está
         * corriendo lo corta), salvo que se pida `deNuevo` (p. ej. al tocar Terminé: que salga ya).
         * `demoraMs`: no antes de eso (el respaldo del vaciado final, que no compita con él).
         */
        fun programar(ctx: Context, deNuevo: Boolean = false, demoraMs: Long = 0L) {
            val js = ctx.getSystemService(JobScheduler::class.java) ?: return
            if (!deNuevo && js.getPendingJob(ID) != null) return
            val info = JobInfo.Builder(ID, ComponentName(ctx, VaciadoJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .setBackoffCriteria(REINTENTO_MS, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .apply { if (demoraMs > 0) setMinimumLatency(demoraMs) }
                .build()
            runCatching { js.schedule(info) }
        }

        /** Una pasada: manda todo lo que pueda. true = quedó algo por falta de señal. */
        fun vaciar(ctx: Context): Boolean {
            val c = ConfigRastreo.leer(ctx)
            // Lo de la jornada que está registrando el servicio lo manda él (en vivo).
            val salvo = if (RastreoServicio.corriendo && c?.activo == true) c.jornadaId else null
            return PosicionesDb(ctx).use { db ->
                db.podar(System.currentTimeMillis() - GUARDAR_MS, c?.jornadaId)
                Vaciar.todo(
                    db,
                    actual = c?.jornadaId,
                    salvo = salvo,
                    mandar = { cred, lote -> ApiRastreo.mandar(cred.api, cred.token, lote) },
                    alMandar = { ConfigRastreo.anotarEnvio(ctx, System.currentTimeMillis()) },
                )
            }
        }
    }

    @Volatile
    private var hilo: Thread? = null

    override fun onStartJob(params: JobParameters): Boolean {
        hilo = thread(name = "vaciado-posiciones") {
            val reintentar = try {
                vaciar(this)
            } catch (e: Exception) {
                true
            }
            jobFinished(params, reintentar)
        }
        return true
    }

    /** El sistema lo corta (se fue la red, se terminó su tiempo): lo que no salió queda y se reintenta. */
    override fun onStopJob(params: JobParameters): Boolean {
        hilo?.interrupt()
        return true
    }
}
