package ar.com.sebigus.tms

/**
 * Mandar lo que quedó guardado en el teléfono. Sin nada de Android para poder probarlo en la JVM: la
 * cola de verdad es PosicionesDb (SQLite) y el envío, ApiRastreo.
 *
 * Nada de lo que guardó el teléfono se tira mientras se pueda mandar: cada jornada sale con SU token
 * (el de la jornada siguiente no sirve para la anterior), y sólo se descarta lo de una jornada vieja
 * cuando su token ya no vale (401) o quedó sin token.
 */

/** Con qué se manda lo de una jornada. */
data class Credencial(val api: String, val token: String)

/** Lo que el vaciado necesita de la base del teléfono. */
interface ColaPosiciones {
    fun leer(jornadaId: Int, max: Int): List<Posicion>
    fun borrarHasta(jornadaId: Int, id: Long)
    fun jornadasConPendientes(): List<Int>
    fun credencial(jornadaId: Int): Credencial?
    /** Los puntos y el token de esa jornada. */
    fun borrarJornada(jornadaId: Int)
}

enum class ResultadoVaciado {
    /** Salió todo. */
    VACIO,

    /** Sin señal (o el servidor no respondió): queda guardado para el próximo intento. */
    SIN_CONEXION,

    /** El token de esa jornada ya no vale: con él no sale más nada. */
    TOKEN_VENCIDO,
}

object Vaciar {
    const val LOTE = 200

    /** Manda lo pendiente de una jornada de a lotes, hasta vaciarla o hasta que algo lo corte. */
    fun jornada(
        cola: ColaPosiciones,
        jornadaId: Int,
        cred: Credencial,
        mandar: (Credencial, List<Posicion>) -> Envio,
        alMandar: () -> Unit = {},
    ): ResultadoVaciado {
        while (true) {
            val lote = cola.leer(jornadaId, LOTE)
            if (lote.isEmpty()) return ResultadoVaciado.VACIO
            when (mandar(cred, lote)) {
                // RECHAZADO: el servidor no lo acepta nunca (400); reintentarlo trabaría todo lo que viene atrás.
                Envio.OK, Envio.RECHAZADO -> {
                    cola.borrarHasta(jornadaId, lote.last().id)
                    alMandar()
                }
                Envio.SIN_CONEXION -> return ResultadoVaciado.SIN_CONEXION
                Envio.TOKEN_VENCIDO -> return ResultadoVaciado.TOKEN_VENCIDO
            }
        }
    }

    /**
     * Todo lo guardado, cada jornada con su token.
     *
     * @param actual la jornada del código que tiene cargado el teléfono: si su token venció, lo suyo se
     *   conserva (al volver a ingresar el código sale con el token nuevo). Lo de las demás ya no tiene
     *   cómo salir y se descarta.
     * @param salvo una jornada que no se toca (la que está mandando el servicio en vivo).
     * @return true si quedó algo por falta de señal (hay que volver a intentar).
     */
    fun todo(
        cola: ColaPosiciones,
        actual: Int?,
        salvo: Int? = null,
        mandar: (Credencial, List<Posicion>) -> Envio,
        alMandar: () -> Unit = {},
    ): Boolean {
        for (j in cola.jornadasConPendientes()) {
            if (j == salvo) continue
            val cred = cola.credencial(j)
            if (cred == null) {
                if (j != actual) cola.borrarJornada(j)
                continue
            }
            when (jornada(cola, j, cred, mandar, alMandar)) {
                ResultadoVaciado.VACIO -> Unit
                // Sin señal no tiene sentido probar las otras: se reintenta todo junto después.
                ResultadoVaciado.SIN_CONEXION -> return true
                ResultadoVaciado.TOKEN_VENCIDO -> if (j != actual) cola.borrarJornada(j)
            }
        }
        return false
    }
}

/**
 * El vaciado final al terminar la jornada (Terminé, fin del día, la cerraron desde otro teléfono).
 *
 * Antes de mandar nada queda agendado el respaldo (VaciadoJob, con red y persistido): con señal débil
 * cada lote tarda hasta ~25 s, y si Android mata el proceso a mitad del vaciado lo que quedó en el
 * teléfono sale igual, sin esperar a que el chofer abra la app. Después se manda lo que se pueda; si
 * quedó algo por falta de señal, se reagenda para que salga apenas vuelva la red.
 */
object Cierre {
    /** El respaldo no corre antes de esto: el vaciado del servicio suele terminar antes y no compiten. */
    const val RESPALDO_MS = 60_000L

    fun terminar(
        agendar: (demoraMs: Long) -> Unit,
        lanzar: (() -> Unit) -> Unit,
        vaciar: () -> Boolean,
        reagendar: () -> Unit,
        despues: () -> Unit,
    ) {
        agendar(RESPALDO_MS)
        lanzar {
            val quedo = try {
                vaciar()
            } catch (e: Exception) {
                true
            }
            if (quedo) reagendar()
            despues()
        }
    }
}

/**
 * El aviso fijo del servicio. Una vez cerrado (el servicio se apaga) no se vuelve a publicar: un envío
 * que terminaba después de apagarlo dejaba "jornada en curso" colgado en la barra, sin servicio que
 * lo sacara.
 */
class ControlAviso(private val publicar: (String) -> Unit, private val sacar: () -> Unit) {
    @Volatile
    private var cerrado = false

    /** Cuándo se publicó por última vez (para refrescar la hora cada tanto). */
    @Volatile
    var ultimo = 0L
        private set

    val abierto: Boolean get() = !cerrado

    @Synchronized
    fun mostrar(texto: String, ahora: Long = System.currentTimeMillis()): Boolean {
        if (cerrado) return false
        ultimo = ahora
        publicar(texto)
        return true
    }

    @Synchronized
    fun cerrar() {
        cerrado = true
        sacar()
    }
}
