package ar.com.sebigus.tms

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

/**
 * Escanear el QR de la hoja de ruta con el escáner de códigos de Google (ML Kit, por Google Play Services):
 * abre su propia pantalla de cámara, así la app no necesita el permiso de CAMERA. El módulo se baja al
 * instalar la app (meta-data `barcode_ui` en el manifiesto) o la primera vez que se usa.
 *
 * escanear() → { texto } con lo que leyó, { cancelado: true } si volvió sin leer nada, o rechaza si el
 * escáner no está disponible (teléfono sin Google Play Services, o el módulo todavía bajando).
 */
@CapacitorPlugin(name = "Escaner")
class EscanerPlugin : Plugin() {

    @PluginMethod
    fun escanear(call: PluginCall) {
        val opciones = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        GmsBarcodeScanning.getClient(activity, opciones)
            .startScan()
            .addOnSuccessListener { codigo -> call.resolve(JSObject().put("texto", codigo.rawValue ?: "")) }
            .addOnCanceledListener { call.resolve(JSObject().put("cancelado", true)) }
            .addOnFailureListener { e -> call.reject(e.message ?: "No se pudo abrir el escáner", e) }
    }
}
