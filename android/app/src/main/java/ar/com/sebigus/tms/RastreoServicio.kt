package ar.com.sebigus.tms

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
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
import androidx.core.content.ContextCompat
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
 *  - Al terminar (Terminé, otro código) deja de medir pero sigue en primer plano hasta mandar lo que
 *    quedó; si no hay señal, lo deja agendado (VaciadoJob) y recién ahí se apaga. Nada se pierde.
 *  - Se apaga solo: si el token venció (401: avisa que hay que volver a ingresar el código), si el
 *    servidor dice que la jornada terminó (lo contesta el latido) o si pasó el día de la jornada.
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

        /** Terminé / otro código: deja de medir, manda lo que quedó y se apaga. */
        const val ACCION_TERMINAR = "ar.com.sebigus.tms.TERMINAR"

        /** La app volvió adelante: latido y, si cambió el permiso (aproximada → precisa), se vuelve a pedir el GPS. */
        const val ACCION_REVISAR = "ar.com.sebigus.tms.REVISAR"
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
    private lateinit var aviso: ControlAviso
    private val enviando = AtomicBoolean(false)
    private val terminando = AtomicBoolean(false)

    /** Android no lo dejó ponerse en primer plano: se avisa y se apaga. */
    private var sinPrimerPlano = false

    /** Llegó otra jornada mientras se vaciaba la anterior ("Entrar con otro código"): al terminar sigue con ésa. */
    @Volatile
    private var revivir = false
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

    private val notificaciones: NotificationManager get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    override fun onCreate() {
        super.onCreate()
        crearCanal()
        aviso = ControlAviso(publicar = { texto -> notificaciones.notify(AVISO, aviso(texto)) }, sacar = { notificaciones.cancel(AVISO) })
        val tipo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        db = PosicionesDb(this)
        try {
            ServiceCompat.startForeground(this, AVISO, aviso("Registrando tu recorrido"), tipo)
            // Volvió a registrar: el aviso de "tu recorrido está en pausa" (o de código vencido) ya no corre.
            Avisos.quitar(this)
        } catch (e: Exception) {
            // Android 12+ no deja ponerlo en primer plano desde atrás (p. ej. si lo revive solo después de
            // cerrar la app): se le avisa al chofer que abra la app, y lo guardado sale con el vaciado.
            sinPrimerPlano = true
        }
        corriendo = true
        fused = LocationServices.getFusedLocationProviderClient(this)
        ejecutor = Executors.newSingleThreadScheduledExecutor()
        ejecutor.scheduleWithFixedDelay({ barrer() }, BARRIDO_SEG, BARRIDO_SEG, TimeUnit.SECONDS)
        ejecutor.scheduleWithFixedDelay({ latir() }, 2, LATIDO_SEG, TimeUnit.SECONDS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (sinPrimerPlano) {
            if (ConfigRastreo.leer(this)?.activo == true) Avisos.retomar(this)
            if (runCatching { db.contarTodo() }.getOrDefault(0) > 0) VaciadoJob.programar(this)
            terminando.set(true)
            aviso.cerrar()
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACCION_TERMINAR) {
            terminar(Fin.TERMINADA)
            return START_NOT_STICKY
        }
        val c = ConfigRastreo.leer(this)
        if (terminando.get()) {
            // Todavía está mandando lo de la jornada que terminó: si ya arrancó otra, sigue con ésa al terminar
            // (y si Android lo mata mientras tanto, vuelve solo con la jornada nueva).
            if (intent?.action == null && c?.activo == true) revivir = true
            return if (revivir) START_STICKY else START_NOT_STICKY
        }
        if (c == null || !c.activo) {
            // No hay jornada registrándose (p. ej. Android lo revivió después de Terminé): manda lo que haya y se apaga.
            terminar(null)
            return START_NOT_STICKY
        }
        if (Politica.vencioElDia(c.hasta, System.currentTimeMillis())) {
            terminar(Fin.FIN_DEL_DIA)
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
            ACCION_REVISAR -> {
                if (config != null && precisa() != precisaAlPedir) pedirUbicaciones()
                ejecutor.execute { latir() }
                return START_STICKY
            }
        }
        registrar(c)
        return START_STICKY
    }

    /** Toma la jornada guardada por el plugin: su token y, si cambió, vuelve a pedir el GPS. */
    private fun registrar(c: ConfigRastreo.Datos) {
        val cambio = config?.let { it.jornadaId != c.jornadaId || it.intervaloSeg != c.intervaloSeg } ?: true
        val tokenNuevo = config?.token != c.token
        config = c
        // Cada jornada sale con su token (lo de una jornada anterior se manda con el suyo, no con éste).
        if (cambio || tokenNuevo) db.guardarCredencial(c.jornadaId, c.api, c.token)
        if (cambio) {
            lento = false
            pedirUbicaciones()
            // Lo de jornadas anteriores no se borra: sale con su propio token (en segundo plano).
            if (db.jornadasConPendientes().any { it != c.jornadaId }) VaciadoJob.programar(this)
        }
    }

    /** ¿Ubicación precisa? Con la aproximada los puntos vienen con error de km y se descartan. */
    private fun precisa(): Boolean = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** Con qué permiso se pidió el GPS por última vez. */
    private var precisaAlPedir: Boolean? = null

    private fun pedirUbicaciones() {
        val c = config ?: return
        precisaAlPedir = precisa()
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
            // Sin permiso de ubicación no hay nada que hacer: el aviso lo muestra la web. La jornada sigue
            // activa: cuando el chofer dé el permiso y vuelva a la app, el plugin lo prende de nuevo.
            stopSelf()
        }
    }

    private fun guardar(l: Location) {
        val c = config ?: return
        if (terminando.get()) return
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

    private fun mandar(cred: Credencial, lote: List<Posicion>): Envio = ApiRastreo.mandar(cred.api, cred.token, lote)

    /** Cada 5 s: ¿se pasó el día de la jornada? Si no, reintenta lo pendiente. */
    private fun barrer() {
        val c = config ?: return
        if (Politica.vencioElDia(c.hasta, System.currentTimeMillis())) terminar(Fin.FIN_DEL_DIA) else enviar()
    }

    /** Manda lo pendiente de la jornada en curso de a lotes. Si no hay señal, queda para el próximo intento. */
    private fun enviar() {
        if (terminando.get()) return
        val c = config ?: return
        if (!enviando.compareAndSet(false, true)) return
        try {
            val r = Vaciar.jornada(db, c.jornadaId, Credencial(c.api, c.token), ::mandar) { ConfigRastreo.anotarEnvio(this, System.currentTimeMillis()) }
            if (Politica.trasEnviar(r) == Reaccion.CODIGO_VENCIDO) codigoVencido()
            else if (r == ResultadoVaciado.SIN_CONEXION) actualizarAviso(db.contar(c.jornadaId))
            else if (System.currentTimeMillis() - aviso.ultimo > 60_000) actualizarAviso(0)
        } catch (e: Exception) {
            // Nunca tirar el servicio por un envío.
        } finally {
            enviando.set(false)
        }
    }

    /**
     * Deja de medir y manda lo que quedó con el servicio todavía en primer plano (así Android no corta
     * el envío a la mitad). Lo que no sale por falta de señal queda agendado en VaciadoJob, que lo
     * manda cuando vuelva la red aunque la app esté cerrada. Recién ahí se apaga, sin dejar el aviso.
     */
    private fun terminar(fin: String?) {
        if (!terminando.compareAndSet(false, true)) return
        // Terminé ya lo anotó el plugin; lo demás lo decide el servicio (si no se cargó otra jornada mientras tanto).
        if (fin != null && fin != Fin.TERMINADA) ConfigRastreo.anotarFin(this, fin, config?.token)
        runCatching { fused.removeLocationUpdates(callback) }
        if (fin == Fin.FIN_DEL_DIA) Avisos.finDelDia(this)
        val pendientes = runCatching { db.contarTodo() }.getOrDefault(0)
        if (pendientes > 0) aviso.mostrar("Mandando $pendientes puntos que quedaron en el teléfono…")
        // El respaldo se agenda antes de lanzar el vaciado: el ejecutor puede estar trabado en un envío y,
        // si Android mata el proceso (ACCION_TERMINAR no es sticky), lo que quedó sale igual.
        Cierre.terminar(
            agendar = { VaciadoJob.programar(this, demoraMs = it) },
            lanzar = { tarea -> ejecutor.execute { tarea() } },
            vaciar = { VaciadoJob.vaciar(this) },
            reagendar = { VaciadoJob.programar(this, deNuevo = true) },
            despues = {
                val otra = ConfigRastreo.leer(this)
                if (revivir && otra != null && otra.activo && !Politica.vencioElDia(otra.hasta, System.currentTimeMillis())) {
                    revivir = false
                    terminando.set(false)
                    config = null
                    aviso.mostrar("Registrando tu recorrido")
                    registrar(otra)
                } else {
                    apagar()
                }
            },
        )
    }

    /**
     * El token del dispositivo ya no vale (401, p. ej. pasaron las 36 h): reintentar no sirve de nada y
     * sólo gasta datos y batería. Deja de medir, avisa que hay que volver a ingresar el código y se
     * apaga. Lo guardado queda: al ingresar el código de nuevo sale con el token nuevo.
     */
    private fun codigoVencido() {
        if (!terminando.compareAndSet(false, true)) return
        ConfigRastreo.anotarFin(this, Fin.CODIGO_VENCIDO, config?.token)
        runCatching { fused.removeLocationUpdates(callback) }
        Avisos.codigoVencido(this, runCatching { db.contarTodo() }.getOrDefault(0))
        apagar()
    }

    private fun apagar() {
        aviso.cerrar()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun latir() {
        if (terminando.get()) return
        val c = config ?: return
        try {
            val (nivel, cargando) = bateria()
            // Con la ubicación aproximada no hay GPS que sirva: En vivo lo ve como GPS apagado.
            val r = ApiRastreo.latir(c.api, c.token, Latido(System.currentTimeMillis(), nivel, cargando, red(), gpsPrendido() && precisa(), primerPlano, version()))
            when (Politica.trasLatir(r)) {
                Reaccion.CODIGO_VENCIDO -> codigoVencido()
                Reaccion.JORNADA_CERRADA -> terminar(Fin.CERRADA)
                Reaccion.SEGUIR -> Unit
            }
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
        notificaciones.createNotificationChannel(canal)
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
            .setContentTitle(if (terminando.get()) "Rutas Sebigus · cerrando la jornada" else "Rutas Sebigus · jornada en curso")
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
        aviso.mostrar(if (pendientes > 0) "Sin señal: $pendientes puntos guardados en el teléfono" else "En vivo para logística ($hora)")
    }

    override fun onDestroy() {
        corriendo = false
        // Lo que se publique después (un envío que termina tarde) ya no vuelve a poner el aviso fijo.
        aviso.cerrar()
        runCatching { fused.removeLocationUpdates(callback) }
        ejecutor.shutdownNow()
        // Si se apagó sin pasar por terminar() (Android lo bajó) y quedó algo, sale en segundo plano.
        if (!terminando.get() && runCatching { db.contarTodo() }.getOrDefault(0) > 0) VaciadoJob.programar(this)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
