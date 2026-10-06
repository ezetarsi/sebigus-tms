package ar.com.sebigus.tms

import android.os.Bundle
import com.getcapacitor.BridgeActivity

/**
 * La app "Rutas Sebigus": la web del chofer empaquetada (arranca en /chofer) más el plugin propio de
 * GPS en segundo plano. Los plugins propios se registran antes de super.onCreate.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(RastreoPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
