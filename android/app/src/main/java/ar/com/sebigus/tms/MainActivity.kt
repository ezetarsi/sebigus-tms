package ar.com.sebigus.tms

import android.os.Bundle
import com.getcapacitor.BridgeActivity

/**
 * La app "Rutas Sebigus": la web del chofer empaquetada (arranca en /chofer) más los plugins propios: GPS
 * en segundo plano y el escáner del QR de la hoja de ruta. Los plugins propios se registran antes de
 * super.onCreate.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(RastreoPlugin::class.java)
        registerPlugin(EscanerPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
