package ar.com.sebigus.tms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Una cola en memoria con la misma forma que PosicionesDb. */
class ColaEnMemoria : ColaPosiciones {
    val puntos = ArrayList<Posicion>()
    val credenciales = HashMap<Int, Credencial>()
    private var proximoId = 1L

    fun agregar(jornadaId: Int, n: Int) {
        repeat(n) { puntos.add(Posicion(id = proximoId++, jornadaId = jornadaId, ts = 1_791_230_000_000 + proximoId * 4_000, lat = -34.6, lng = -58.4, precision = 8f, velocidad = null, rumbo = null, bateria = null)) }
    }

    fun cuantos(jornadaId: Int) = puntos.count { it.jornadaId == jornadaId }

    override fun leer(jornadaId: Int, max: Int) = puntos.filter { it.jornadaId == jornadaId }.sortedBy { it.id }.take(max)
    override fun borrarHasta(jornadaId: Int, id: Long) {
        puntos.removeAll { it.jornadaId == jornadaId && it.id <= id }
    }
    override fun jornadasConPendientes() = puntos.map { it.jornadaId }.distinct().sorted()
    override fun credencial(jornadaId: Int) = credenciales[jornadaId]
    override fun borrarJornada(jornadaId: Int) {
        puntos.removeAll { it.jornadaId == jornadaId }
        credenciales.remove(jornadaId)
    }
}

/** Un servidor de mentira: qué tokens valen y si hay señal. Anota lo que recibió cada token. */
class ServidorFalso(var hayRed: Boolean = true, val vencidos: MutableSet<String> = HashSet()) {
    val recibidos = HashMap<String, Int>()

    fun mandar(cred: Credencial, lote: List<Posicion>): Envio = when {
        !hayRed -> Envio.SIN_CONEXION
        cred.token in vencidos -> Envio.TOKEN_VENCIDO
        else -> {
            recibidos[cred.token] = (recibidos[cred.token] ?: 0) + lote.size
            Envio.OK
        }
    }
}

class VaciadoTest {
    private val hoy = Credencial("https://tms.sebigus.com.ar", "token-hoy")
    private val ayer = Credencial("https://tms.sebigus.com.ar", "token-ayer")

    @Test
    fun terminoSinSenalYNadaSePierdeHastaQueVuelveLaRed() {
        // Las últimas entregas sin cobertura: una hora de puntos en el teléfono al tocar Terminé.
        val cola = ColaEnMemoria().apply { agregar(7, 900); credenciales[7] = hoy }
        val servidor = ServidorFalso(hayRed = false)

        val reintentar = Vaciar.todo(cola, actual = 7, mandar = servidor::mandar)
        assertTrue("sin señal hay que volver a intentar", reintentar)
        assertEquals(900, cola.cuantos(7))

        servidor.hayRed = true
        assertFalse(Vaciar.todo(cola, actual = 7, mandar = servidor::mandar))
        assertEquals(0, cola.cuantos(7))
        assertEquals(900, servidor.recibidos["token-hoy"])
    }

    @Test
    fun loDeLaJornadaAnteriorSaleConSuTokenAntesDeDescartarse() {
        // Ayer quedaron 300 puntos sin mandar; hoy el chofer ingresó otro código.
        val cola = ColaEnMemoria().apply {
            agregar(6, 300)
            credenciales[6] = ayer
            agregar(7, 10)
            credenciales[7] = hoy
        }
        val servidor = ServidorFalso()
        assertFalse(Vaciar.todo(cola, actual = 7, mandar = servidor::mandar))
        assertEquals(300, servidor.recibidos["token-ayer"])
        assertEquals(10, servidor.recibidos["token-hoy"])
        assertTrue(cola.puntos.isEmpty())
    }

    @Test
    fun conElTokenDeUnaJornadaViejaVencidoSeDescartaPeroElDeLaActualSeConserva() {
        val cola = ColaEnMemoria().apply {
            agregar(6, 50)
            credenciales[6] = ayer
            agregar(7, 20)
            credenciales[7] = hoy
        }
        val servidor = ServidorFalso(vencidos = mutableSetOf("token-ayer", "token-hoy"))
        assertFalse(Vaciar.todo(cola, actual = 7, mandar = servidor::mandar))
        assertEquals("lo de ayer ya no tiene cómo salir", 0, cola.cuantos(6))
        // Lo de hoy queda: al volver a ingresar el código sale con el token nuevo.
        assertEquals(20, cola.cuantos(7))
        cola.credenciales[7] = Credencial(hoy.api, "token-nuevo")
        assertFalse(Vaciar.todo(cola, actual = 7, mandar = servidor::mandar))
        assertEquals(20, servidor.recibidos["token-nuevo"])
    }

    @Test
    fun noTocaLaJornadaQueEstaMandandoElServicio() {
        val cola = ColaEnMemoria().apply {
            agregar(6, 5)
            credenciales[6] = ayer
            agregar(7, 5)
            credenciales[7] = hoy
        }
        val servidor = ServidorFalso()
        Vaciar.todo(cola, actual = 7, salvo = 7, mandar = servidor::mandar)
        assertEquals(0, cola.cuantos(6))
        assertEquals(5, cola.cuantos(7))
    }

    @Test
    fun mandaDeALotesYAnotaCadaEnvio() {
        val cola = ColaEnMemoria().apply { agregar(7, 450); credenciales[7] = hoy }
        val lotes = ArrayList<Int>()
        var anotados = 0
        val r = Vaciar.jornada(cola, 7, hoy, { _, lote -> lotes.add(lote.size); Envio.OK }) { anotados++ }
        assertEquals(ResultadoVaciado.VACIO, r)
        assertEquals(listOf(200, 200, 50), lotes)
        assertEquals(3, anotados)
    }

    @Test
    fun unLoteRechazadoNoTrabaLoQueVieneAtras() {
        val cola = ColaEnMemoria().apply { agregar(7, 250); credenciales[7] = hoy }
        var n = 0
        val r = Vaciar.jornada(cola, 7, hoy, { _, _ -> if (n++ == 0) Envio.RECHAZADO else Envio.OK })
        assertEquals(ResultadoVaciado.VACIO, r)
        assertEquals(0, cola.cuantos(7))
    }

    @Test
    fun puntosSinTokenDeOtraJornadaSeDescartan() {
        val cola = ColaEnMemoria().apply { agregar(5, 3); agregar(7, 3) }
        Vaciar.todo(cola, actual = 7, mandar = ServidorFalso()::mandar)
        assertEquals(0, cola.cuantos(5))
        assertEquals("los de la jornada actual esperan su token", 3, cola.cuantos(7))
    }
}

class CierreTest {
    @Test
    fun siAndroidMataElProcesoAMitadDelVaciadoFinalQuedaAgendado() {
        val pasos = ArrayList<String>()
        // El ejecutor está trabado en un envío con señal débil y el proceso muere antes de que corra el vaciado.
        Cierre.terminar(
            agendar = { pasos.add("respaldo en ${it / 1000} s") },
            lanzar = { pasos.add("lanzado") },
            vaciar = { pasos.add("vació"); false },
            reagendar = { pasos.add("reagendó") },
            despues = { pasos.add("apagó") },
        )
        assertEquals(listOf("respaldo en 60 s", "lanzado"), pasos)
    }

    @Test
    fun sinSenalSeReagendaParaApenasVuelvaLaRed() {
        val pasos = ArrayList<String>()
        val cierre = { quedo: () -> Boolean ->
            pasos.clear()
            Cierre.terminar(agendar = { pasos.add("respaldo") }, lanzar = { it() }, vaciar = quedo, reagendar = { pasos.add("reagendó") }, despues = { pasos.add("apagó") })
            pasos.toList()
        }
        assertEquals(listOf("respaldo", "reagendó", "apagó"), cierre { true })
        assertEquals("un error al mandar cuenta como que quedó algo", listOf("respaldo", "reagendó", "apagó"), cierre { throw java.io.IOException("se cortó") })
        assertEquals(listOf("respaldo", "apagó"), cierre { false })
    }
}

class ControlAvisoTest {
    @Test
    fun despuesDeCerrarNoVuelveAPublicarElAvisoFijo() {
        val publicados = ArrayList<String>()
        var sacado = 0
        val aviso = ControlAviso(publicar = { publicados.add(it) }, sacar = { sacado++ })
        assertTrue(aviso.mostrar("En vivo para logística (15:00)"))
        aviso.cerrar()
        // El último envío termina después de apagar el servicio (sin señal): no tiene que dejar "jornada en curso".
        assertFalse(aviso.mostrar("Sin señal: 312 puntos guardados en el teléfono"))
        assertEquals(listOf("En vivo para logística (15:00)"), publicados)
        assertEquals(1, sacado)
        assertFalse(aviso.abierto)
    }
}
