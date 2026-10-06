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
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.location.LocationManagerCompat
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
 * GPS en segundo plano y en tiempo real mientras dura la jornada: servicio en primer plano (con su
 * aviso fijo, como exige Android) que pide ubicaciones al FusedLocationProvider, las guarda en
 * SQLite y las manda enseguida a /api/chofer/posiciones con el token del dispositivo.
 *
 *  - En movimiento, un punto cada `intervaloSeg` (4 s); quieto más de un minuto, cada 30 s (cuida la
 *    batería); vuelve a 4 s apenas se mueve.
 *  - Cada punto se manda al toque (juntando lo que haya pendiente); sin señal quedan en el teléfono y
 *    salen cuando vuelve. Un barrido cada 5 s reintenta.
 *  - Latido cada 60 s aunque esté quieto: batería, red, GPS prendido y app adelante o atrás.
 *
 * Anda con la pantalla apagada y con el WebView dormido; si Android lo mata, vuelve solo
 * (START_STICKY) con la configuración guardada.
 */
class RastreoServicio : Service() {

    companion object {
        const val CANAL = "recorrido"
        const val AVISO = 4711
        const val ACCION_POSICION = "ar.com.sebigus.tms.POSICION"
        const val ACCION_ENVIAR = "ar.com.sebigus.tms.ENVIAR"
        const val ACCION_LATIR = "ar.com.sebigus.tms.LATIR"
        private const val QUIETO_SEG = 30L
        private const val QUIETO_DESPUES_MS = 60_000L
        private const val BARRIDO_SEG = 5L
        private const val LATIDO_SEG = 60L

        @Volatile
        var corriendo = false
            private set

        /** Lo pone el plugin cuando la app pasa adelante o atrás. */
        @Volatile
        var primerPlano = false
    }

    private lateinit var fused: FusedLocationProviderClient
    private lateinit var db: PosicionesDb
    private lateinit var ejecutor: ScheduledExecutorService
    private val enviando = AtomicBoolean(false)
    private var config: ConfigRastreo.Datos? = null

    /** Modo de muestreo actual: rápido (en movimiento) o lento (quieto). */
    private var lento = false
    private var quietoDesde = 0L
    private var ultimoGuardado: Location? = null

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
        ejecutor.scheduleWithFixedDelay({ enviar() }, BARRIDO_SEG, BARRIDO_SEG, TimeUnit.SECONDS)
        ejecutor.scheduleWithFixedDelay({ latir() }, 2, LATIDO_SEG, TimeUnit.SECONDS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val c = ConfigRastreo.leer(this)
        if (c == null || !c.activo) {
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACCION_ENVIAR -> {
                ejecutor.execute { enviar() }
                return START_STICKY
            }
            ACCION_LATIR -> {
                ejecutor.execute { latir() }
                return START_STICKY
            }
        }
        val cambio = config?.let { it.jornadaId != c.jornadaId || it.intervaloSeg != c.intervaloSeg } ?: true
        config = c
        if (cambio) {
            db.borrarOtrasJornadas(c.jornadaId)
            lento = false
            pedirUbicaciones()
        }
        return START_STICKY
    }

    private fun pedirUbicaciones() {
        val c = config ?: return
        val intervalo = if (lento) QUIETO_SEG * 1000L else c.intervaloSeg * 1000L
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalo)
            .setMinUpdateIntervalMillis(if (lento) 10_000L else 2_000L)
            .setWaitForAccurateLocation(false)
            .setMaxUpdateDelayMillis(0)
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
        val ahora = System.currentTimeMillis()
        val previo = ultimoGuardado
        val movido = previo?.distanceTo(l) ?: Float.MAX_VALUE
        val velocidad = if (l.hasSpeed()) l.speed else null

        // ¿Quieto o en movimiento? Cambia el intervalo del GPS.
        val quieto = (velocidad ?: 0f) < 1f && movido < 20f
        if (quieto) {
            if (quietoDesde == 0L) quietoDesde = ahora
            if (!lento && ahora - quietoDesde > QUIETO_DESPUES_MS) {
                lento = true
                pedirUbicaciones()
            }
        } else {
            quietoDesde = 0L
            if (lento && ((velocidad ?: 0f) > 2f || movido > 30f)) {
                lento = false
                pedirUbicaciones()
            }
        }

        val p = Posicion(
            jornadaId = c.jornadaId,
            ts = l.time.takeIf { it > 0 } ?: ahora,
            lat = l.latitude,
            lng = l.longitude,
            precision = if (l.hasAccuracy()) l.accuracy else null,
            velocidad = velocidad,
            rumbo = if (l.hasBearing()) l.bearing else null,
            bateria = bateria().first,
        )
        db.insertar(p)
        ultimoGuardado = l
        ConfigRastreo.anotarPosicion(this, p)
        // A la web (si está abierta) para dibujar "estoy acá".
        sendBroadcast(
            Intent(ACCION_POSICION).setPackage(packageName)
                .putExtra("ts", p.ts).putExtra("lat", p.lat).putExtra("lng", p.lng)
                .putExtra("precision", p.precision ?: -1f).putExtra("velocidad", p.velocidad ?: -1f).putExtra("rumbo", p.rumbo ?: -1f),
        )
        // Tiempo real: se manda ya (con lo que hubiera pendiente).
        runCatching { ejecutor.execute { enviar() } }
    }

    /** Manda lo pendiente de a lotes de 200. Si no hay señal, queda para el próximo intento. */
    private fun enviar() {
        val c = config ?: ConfigRastreo.leer(this) ?: return
        if (!enviando.compareAndSet(false, true)) return
        try {
            var falta = false
            while (true) {
                val lote = db.leer(c.jornadaId, 200)
                if (lote.isEmpty()) break
                when (ApiRastreo.mandar(c.api, c.token, lote)) {
                    Envio.OK, Envio.RECHAZADO -> db.borrarHasta(c.jornadaId, lote.last().id)
                    // Sin señal o el token venció (la web arranca de nuevo con el nuevo): queda guardado.
                    Envio.SIN_CONEXION, Envio.TOKEN_VENCIDO -> {
                        falta = true
                        break
                    }
                }
                ConfigRastreo.anotarEnvio(this, System.currentTimeMillis())
            }
            if (falta) actualizarAviso(db.contar(c.jornadaId))
            else if (System.currentTimeMillis() - ultimoAviso > 60_000) actualizarAviso(0)
        } catch (e: Exception) {
            // Nunca tirar el servicio por un envío.
        } finally {
            enviando.set(false)
        }
    }

    private fun latir() {
        val c = config ?: ConfigRastreo.leer(this) ?: return
        try {
            val (nivel, cargando) = bateria()
            ApiRastreo.latir(c.api, c.token, Latido(System.currentTimeMillis(), nivel, cargando, red(), gpsPrendido(), primerPlano, version()))
        } catch (e: Exception) {
        }
    }

    private fun bateria(): Pair<Int?, Boolean?> = try {
        val bm = getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 } to bm.isCharging
    } catch (e: Exception) {
        null to null
    }

    private fun red(): String = try {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val cap = cm.getNetworkCapabilities(cm.activeNetwork)
        when {
            cap == null -> "ninguna"
            cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            cap.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "celular"
            else -> "otra"
        }
    } catch (e: Exception) {
        "desconocida"
    }

    private fun gpsPrendido(): Boolean = try {
        LocationManagerCompat.isLocationEnabled(getSystemService(Context.LOCATION_SERVICE) as LocationManager)
    } catch (e: Exception) {
        true
    }

    private fun version(): String? = try {
        packageManager.getPackageInfo(packageName, 0).versionName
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

    @Volatile
    private var ultimoAviso = 0L

    private fun actualizarAviso(pendientes: Int) {
        ultimoAviso = System.currentTimeMillis()
        val hora = SimpleDateFormat("HH:mm", Locale.ROOT).format(Date())
        val texto = if (pendientes > 0) "Sin señal: $pendientes puntos guardados en el teléfono" else "En vivo para logística ($hora)"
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
