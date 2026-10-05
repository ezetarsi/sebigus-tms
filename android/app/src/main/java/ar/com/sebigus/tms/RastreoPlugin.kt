package ar.com.sebigus.tms

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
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
 *   iniciar({ api, token, jornadaId })      prende el servicio de GPS en segundo plano
 *   detener()                               lo apaga (al tocar Terminé); manda lo que quedó
 *   estado()                                activo, puntos pendientes, último envío, última posición
 *   enviarAhora()                           manda ya lo pendiente
 *   evento 'posicion'                       cada punto nuevo, para dibujarlo en el mapa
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

    // La app adelante o atrás va en el latido (así En vivo sabe si el chofer la tiene abierta).
    override fun handleOnResume() {
        super.handleOnResume()
        avisarPlano(true)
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

    private fun permisoUbicacion(): String = when (getPermissionState("ubicacion")) {
        PermissionState.GRANTED -> "concedido"
        PermissionState.DENIED -> "denegado"
        else -> "preguntar"
    }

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
        ConfigRastreo.guardar(context, ConfigRastreo.Datos(api, token, jornadaId, intervalo, activo = true))
        if (getPermissionState("ubicacion") == PermissionState.GRANTED) {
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

    @PluginMethod
    fun detener(call: PluginCall) {
        ConfigRastreo.desactivar(context)
        context.stopService(Intent(context, RastreoServicio::class.java))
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
        call.resolve(estado())
    }

    private fun estado(): JSObject {
        val c = ConfigRastreo.leer(context)
        val r = JSObject()
        r.put("activo", RastreoServicio.corriendo && c?.activo == true)
        r.put("pendientes", if (c != null) PosicionesDb(context).use { it.contar(c.jornadaId) } else 0)
        r.put("ultimoEnvio", ConfigRastreo.ultimoEnvio(context))
        r.put("permiso", permisoUbicacion())
        val u = ConfigRastreo.ultimaPosicion(context)
        if (u != null) r.put("ultimaPosicion", JSObject().put("ts", u.first).put("lat", u.second).put("lng", u.third))
        else r.put("ultimaPosicion", org.json.JSONObject.NULL)
        return r
    }
}
