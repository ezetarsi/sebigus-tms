package ar.com.sebigus.tms

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * GPS en segundo plano mientras dura la jornada: servicio en primer plano (con su aviso fijo, como
 * exige Android) que pide ubicaciones al FusedLocationProvider, las guarda en SQLite y las manda en
 * lotes a /api/chofer/posiciones con el token del dispositivo. Anda con la pantalla apagada y con el
 * WebView dormido; si Android lo mata, vuelve solo (START_STICKY) con la configuración guardada.
 */
class RastreoServicio : Service() {

    companion object {
        const val CANAL = "recorrido"
        const val AVISO = 4711
        const val ACCION_POSICION = "ar.com.sebigus.tms.POSICION"
        const val ACCION_ENVIAR = "ar.com.sebigus.tms.ENVIAR"
        /** Cada cuánto se manda lo juntado (y antes, si se juntan muchas). */
        private const val LOTE_SEG = 30L
        private const val LOTE_MAX = 20

        @Volatile
        var corriendo = false
            private set
    }

    private lateinit var fused: FusedLocationProviderClient
    private lateinit var db: PosicionesDb
    private lateinit var ejecutor: ScheduledExecutorService
    private val enviando = AtomicBoolean(false)
    private var nuevas = 0
    private var config: ConfigRastreo.Datos? = null

    private val callback = object : LocationCallback() {
        override fun onLocationResult(r: LocationResult) {
            for (l in r.locations) guardar(l)
        }
    }

    override fun onCreate() {
        super.onCreate()
        crearCanal()
        val tipo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        ServiceCompat.startForeground(this, AVISO, aviso("Registrando tu recorrido"), tipo)
        corriendo = true
        db = PosicionesDb(this)
        fused = LocationServices.getFusedLocationProviderClient(this)
        ejecutor = Executors.newSingleThreadScheduledExecutor()
        ejecutor.scheduleWithFixedDelay({ enviar() }, 10, LOTE_SEG, TimeUnit.SECONDS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val c = ConfigRastreo.leer(this)
        if (c == null || !c.activo) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACCION_ENVIAR) {
            ejecutor.execute { enviar() }
            return START_STICKY
        }
        val cambio = config?.let { it.jornadaId != c.jornadaId || it.intervaloSeg != c.intervaloSeg } ?: true
        config = c
        if (cambio) {
            db.borrarOtrasJornadas(c.jornadaId)
            pedirUbicaciones(c.intervaloSeg)
        }
        return START_STICKY
    }

    private fun pedirUbicaciones(intervaloSeg: Int) {
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervaloSeg * 1000L)
            .setMinUpdateIntervalMillis(5_000L)
            .setMinUpdateDistanceMeters(10f)
            .setWaitForAccurateLocation(false)
            .build()
        try {
            fused.removeLocationUpdates(callback)
            fused.requestLocationUpdates(req, callback, Looper.getMainLooper())
        } catch (e: SecurityException) {
            // Sin permiso de ubicación no hay nada que hacer: el aviso lo muestra la web.
            ConfigRastreo.desactivar(this)
            stopSelf()
        }
    }

    private fun guardar(l: Location) {
        val c = config ?: return
        if (l.hasAccuracy() && l.accuracy > 200f) return
        val p = Posicion(
            jornadaId = c.jornadaId,
            ts = l.time.takeIf { it > 0 } ?: System.currentTimeMillis(),
            lat = l.latitude,
            lng = l.longitude,
            precision = if (l.hasAccuracy()) l.accuracy else null,
            velocidad = if (l.hasSpeed()) l.speed else null,
            rumbo = if (l.hasBearing()) l.bearing else null,
            bateria = bateria(),
        )
        db.insertar(p)
        ConfigRastreo.anotarPosicion(this, p)
        // A la web (si está abierta) para dibujar "estoy acá".
        sendBroadcast(
            Intent(ACCION_POSICION).setPackage(packageName)
                .putExtra("ts", p.ts).putExtra("lat", p.lat).putExtra("lng", p.lng)
                .putExtra("precision", p.precision ?: -1f).putExtra("velocidad", p.velocidad ?: -1f).putExtra("rumbo", p.rumbo ?: -1f),
        )
        if (++nuevas >= LOTE_MAX) {
            nuevas = 0
            ejecutor.execute { enviar() }
        }
    }

    /** Manda lo pendiente de a lotes de 200. Si no hay señal, queda para la próxima. */
    private fun enviar() {
        val c = config ?: ConfigRastreo.leer(this) ?: return
        if (!enviando.compareAndSet(false, true)) return
        try {
            while (true) {
                val lote = db.leer(c.jornadaId, 200)
                if (lote.isEmpty()) break
                when (ApiRastreo.mandar(c.api, c.token, lote)) {
                    Envio.OK, Envio.RECHAZADO -> db.borrarHasta(c.jornadaId, lote.last().id)
                    Envio.SIN_CONEXION -> break
                    // El token venció (otro día / se volvió a ingresar): la web arranca de nuevo con el nuevo.
                    Envio.TOKEN_VENCIDO -> break
                }
                ConfigRastreo.anotarEnvio(this, System.currentTimeMillis())
            }
            actualizarAviso(db.contar(c.jornadaId))
        } catch (e: Exception) {
            // Nunca tirar el servicio por un envío.
        } finally {
            enviando.set(false)
        }
    }

    private fun bateria(): Int? = try {
        (getSystemService(Context.BATTERY_SERVICE) as BatteryManager).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
    } catch (e: Exception) {
        null
    }

    private fun crearCanal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val canal = NotificationChannel(CANAL, "Recorrido de la jornada", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Aviso fijo mientras la app registra el recorrido para logística."
            setShowBadge(false)
        }
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(canal)
    }

    private fun aviso(detalle: String): Notification {
        val abrir = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CANAL)
            .setSmallIcon(R.drawable.ic_stat_recorrido)
            .setContentTitle("Rutas Sebigus · jornada en curso")
            .setContentText(detalle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(abrir)
            .build()
    }

    private fun actualizarAviso(pendientes: Int) {
        val hora = SimpleDateFormat("HH:mm", Locale.ROOT).format(Date())
        val texto = if (pendientes > 0) "Sin señal: $pendientes puntos guardados en el teléfono" else "Recorrido al día ($hora)"
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(AVISO, aviso(texto))
    }

    override fun onDestroy() {
        corriendo = false
        try {
            fused.removeLocationUpdates(callback)
        } catch (e: Exception) {
        }
        // Un último envío con lo que quedó (en segundo plano) y se apaga.
        ejecutor.execute { enviar() }
        ejecutor.shutdown()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
