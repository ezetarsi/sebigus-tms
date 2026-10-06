package ar.com.sebigus.tms

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * Puente con la web (src/pages/chofer/nativo.ts → registerPlugin('Rastreo')).
 *
 *   pedirPermisos()                         ubicación (y notificaciones en Android 13+)
 *   iniciar({ api, token, jornadaId, hasta }) prende el servicio de GPS en segundo plano hasta `hasta` (ms)
 *   detener()                               deja de medir (al tocar Terminé); manda lo que quedó y se apaga
 *   estado()                                activo, puntos pendientes, último envío, última posición y
 *                                           por qué dejó de registrar (fin: terminada, codigo_vencido, fin_del_dia, cerrada)
 *   enviarAhora()                           manda ya lo pendiente (también lo de jornadas anteriores)
 *   abrirAjustes()                          los ajustes de la app (permiso bloqueado o ubicación aproximada)
 *   evento 'posicion'                       cada punto nuevo, para dibujarlo en el mapa
 *   evento 'estado'                         al volver a la app (p. ej. de Ajustes): permiso y si registra
 */
@CapacitorPlugin(
    name = "Rastreo",
    permissions = [
        Permission(alias = "ubicacion", strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION]),
        Permission(alias = "notificaciones", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class RastreoPlugin : Plugin() {

    private var receptor: BroadcastReceiver? = null

    override fun load() {
        RastreoServicio.primerPlano = true
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                val p = JSObject()
                p.put("ts", i.getLongExtra("ts", System.currentTimeMillis()))
                p.put("lat", i.getDoubleExtra("lat", 0.0))
                p.put("lng", i.getDoubleExtra("lng", 0.0))
                i.getFloatExtra("precision", -1f).takeIf { it >= 0 }?.let { p.put("precision", it.toDouble()) }
                i.getFloatExtra("velocidad", -1f).takeIf { it >= 0 }?.let { p.put("velocidad", it.toDouble()) }
                i.getFloatExtra("rumbo", -1f).takeIf { it >= 0 }?.let { p.put("rumbo", it.toDouble()) }
                notifyListeners("posicion", p)
            }
        }
        ContextCompat.registerReceiver(context, r, IntentFilter(RastreoServicio.ACCION_POSICION), ContextCompat.RECEIVER_NOT_EXPORTED)
        receptor = r
    }

    /**
     * La app vuelve adelante. Si el chofer dio el permiso de ubicación mientras tanto (desde Ajustes, o
     * pasó de aproximada a precisa), el GPS arranca ya, sin tener que cerrar la app; y la web se entera
     * (evento 'estado') para sacar el cartel de error.
     */
    override fun handleOnResume() {
        super.handleOnResume()
        RastreoServicio.primerPlano = true
        val c = ConfigRastreo.leer(context)
        val vencio = c != null && Politica.vencioElDia(c.hasta, System.currentTimeMillis())
        if (Politica.hayQueArrancar(c?.activo == true, RastreoServicio.corriendo, puedeMedir(), vencio)) {
            // Con la app adelante Android deja prender el servicio en primer plano.
            runCatching { ContextCompat.startForegroundService(context, Intent(context, RastreoServicio::class.java)) }
        } else if (RastreoServicio.corriendo) {
            // La app adelante va en el latido; y si cambió el permiso, vuelve a pedir el GPS.
            runCatching { context.startService(Intent(context, RastreoServicio::class.java).setAction(RastreoServicio.ACCION_REVISAR)) }
        }
        notifyListeners("estado", estado())
    }

    override fun handleOnPause() {
        super.handleOnPause()
        avisarPlano(false)
    }

    private fun avisarPlano(adelante: Boolean) {
        RastreoServicio.primerPlano = adelante
        if (RastreoServicio.corriendo) runCatching { context.startService(Intent(context, RastreoServicio::class.java).setAction(RastreoServicio.ACCION_LATIR)) }
    }

    override fun handleOnDestroy() {
        receptor?.let { runCatching { context.unregisterReceiver(it) } }
        receptor = null
        super.handleOnDestroy()
    }

    private fun concedido(permiso: String) = ContextCompat.checkSelfPermission(context, permiso) == PackageManager.PERMISSION_GRANTED

    /** Con la ubicación aproximada (Android 12+) también arranca: los latidos llegan y la web pide la precisa. */
    private fun puedeMedir(): Boolean = Politica.puedeMedir(concedido(Manifest.permission.ACCESS_FINE_LOCATION), concedido(Manifest.permission.ACCESS_COARSE_LOCATION))

    private fun permisoUbicacion(): String = Politica.permiso(
        fino = concedido(Manifest.permission.ACCESS_FINE_LOCATION),
        grueso = concedido(Manifest.permission.ACCESS_COARSE_LOCATION),
        // Capacitor recuerda el "no volver a preguntar": Android ya no muestra el diálogo, hay que ir a Ajustes.
        bloqueado = getPermissionState("ubicacion") == PermissionState.DENIED,
    )

    private fun faltanNotificaciones(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState("notificaciones") != PermissionState.GRANTED

    @PluginMethod
    fun pedirPermisos(call: PluginCall) {
        if (getPermissionState("ubicacion") == PermissionState.GRANTED && !faltanNotificaciones()) {
            call.resolve(JSObject().put("ubicacion", "concedido"))
            return
        }
        val alias = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) arrayOf("ubicacion", "notificaciones") else arrayOf("ubicacion")
        requestPermissionForAliases(alias, call, "alPedirPermisos")
    }

    @PermissionCallback
    private fun alPedirPermisos(call: PluginCall) {
        call.resolve(JSObject().put("ubicacion", permisoUbicacion()))
    }

    @PluginMethod
    fun iniciar(call: PluginCall) {
        val api = call.getString("api")?.trimEnd('/')
        val token = call.getString("token")
        val jornadaId = call.getInt("jornadaId")
        if (api.isNullOrBlank() || token.isNullOrBlank() || jornadaId == null) {
            call.reject("Faltan api, token o jornadaId")
            return
        }
        val intervalo = (call.getInt("intervaloSeg") ?: 4).coerceIn(3, 120)
        val ahora = System.currentTimeMillis()
        // Hasta cuándo: el cierre del día de la jornada (lo calcula la web con la fecha del plan).
        val hasta = Politica.hasta((call.data.opt("hasta") as? Number)?.toLong(), ahora)
        val vencio = Politica.vencioElDia(hasta, ahora)
        ConfigRastreo.guardar(context, ConfigRastreo.Datos(api, token, jornadaId, intervalo, activo = !vencio, hasta = hasta))
        // El token queda con lo de esta jornada: si el chofer vuelve a ingresar el código, lo guardado sale con el nuevo.
        runCatching { PosicionesDb(context).use { it.guardarCredencial(jornadaId, api, token) } }
        if (vencio) {
            // Ya cerró el día de la jornada: no se vuelve a prender (la web le pide que toque Terminé). Si
            // el servicio seguía corriendo (p. ej. lo había prendido una versión anterior sin tope), se frena.
            ConfigRastreo.anotarFin(context, Fin.FIN_DEL_DIA)
            if (RastreoServicio.corriendo) terminarServicio()
            else if (hayPendientes()) VaciadoJob.programar(context)
            call.resolve(estado())
            return
        }
        if (puedeMedir()) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, RastreoServicio::class.java))
            } catch (e: Exception) {
                // Android 12+ no deja arrancar un servicio en primer plano desde segundo plano: se reintenta al volver.
                call.reject("No pude prender el GPS: ${e.message}")
                return
            }
        }
        call.resolve(estado())
    }

    /**
     * Deja de medir. El servicio no se corta de golpe: manda lo que quedó en el teléfono y recién ahí se
     * apaga; lo que no sale por falta de señal queda agendado y sale solo cuando vuelve la red.
     */
    @PluginMethod
    fun detener(call: PluginCall) {
        ConfigRastreo.anotarFin(context, Fin.TERMINADA)
        if (RastreoServicio.corriendo) {
            terminarServicio()
        } else if (hayPendientes()) {
            // La app se abre con la jornada ya terminada y quedó algo de antes: que salga.
            VaciadoJob.programar(context)
        }
        call.resolve(estado())
    }

    @PluginMethod
    fun estado(call: PluginCall) {
        call.resolve(estado())
    }

    @PluginMethod
    fun enviarAhora(call: PluginCall) {
        if (RastreoServicio.corriendo) {
            context.startService(Intent(context, RastreoServicio::class.java).setAction(RastreoServicio.ACCION_ENVIAR))
        }
        if (hayPendientes()) VaciadoJob.programar(context, deNuevo = true)
        call.resolve(estado())
    }

    @PluginMethod
    fun abrirAjustes(call: PluginCall) {
        val ajustes = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(ajustes) }
            .onSuccess { call.resolve() }
            .onFailure { call.reject("No pude abrir los ajustes: " + it.message) }
    }

    /** El servicio deja de medir, manda lo que quedó y se apaga (lo que no sale queda agendado). */
    private fun terminarServicio() {
        val terminar = Intent(context, RastreoServicio::class.java).setAction(RastreoServicio.ACCION_TERMINAR)
        if (runCatching { context.startService(terminar) }.isFailure) {
            context.stopService(Intent(context, RastreoServicio::class.java))
            VaciadoJob.programar(context, deNuevo = true)
        }
    }

    private fun hayPendientes(): Boolean = runCatching { PosicionesDb(context).use { it.contarTodo() } > 0 }.getOrDefault(false)

    private fun estado(): JSObject {
        val c = ConfigRastreo.leer(context)
        val r = JSObject()
        r.put("activo", RastreoServicio.corriendo && c?.activo == true)
        // Todo lo que falta mandar (también lo de una jornada anterior).
        r.put("pendientes", runCatching { PosicionesDb(context).use { it.contarTodo() } }.getOrDefault(0))
        r.put("ultimoEnvio", ConfigRastreo.ultimoEnvio(context))
        r.put("permiso", permisoUbicacion())
        r.put("fin", ConfigRastreo.fin(context) ?: org.json.JSONObject.NULL)
        val u = ConfigRastreo.ultimaPosicion(context)
        if (u != null) r.put("ultimaPosicion", JSObject().put("ts", u.first).put("lat", u.second).put("lng", u.third))
        else r.put("ultimaPosicion", org.json.JSONObject.NULL)
        return r
    }
}
