package ar.com.sebigus.tms

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Cuándo el servicio de GPS se apaga solo (sin que nadie toque Terminé). */
class PoliticaTest {
    private val ahora = 1_791_230_000_000L

    @Test
    fun conElTokenVencidoSeApagaEnVezDeReintentarCadaCincoSegundos() {
        assertEquals(Reaccion.CODIGO_VENCIDO, Politica.trasEnviar(ResultadoVaciado.TOKEN_VENCIDO))
        assertEquals(Reaccion.CODIGO_VENCIDO, Politica.trasLatir(Respuesta(Envio.TOKEN_VENCIDO, null)))
        // Sin señal no: lo guardado sale cuando vuelve.
        assertEquals(Reaccion.SEGUIR, Politica.trasEnviar(ResultadoVaciado.SIN_CONEXION))
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta(Envio.SIN_CONEXION, null)))
    }

    @Test
    fun conElTokenVencidoNoVuelveAMandarElMismoLote() {
        val cola = ColaEnMemoria().apply { agregar(7, 900) }
        var pedidos = 0
        val r = Vaciar.jornada(cola, 7, Credencial("https://tms.sebigus.com.ar", "viejo"), { _, _ -> pedidos++; Envio.TOKEN_VENCIDO })
        assertEquals(ResultadoVaciado.TOKEN_VENCIDO, r)
        assertEquals(1, pedidos)
        assertEquals("lo guardado queda para cuando vuelva a ingresar el código", 900, cola.cuantos(7))
    }

    @Test
    fun seApagaSiElServidorDiceQueLaJornadaTermino() {
        assertEquals(Reaccion.JORNADA_CERRADA, Politica.trasLatir(Respuesta(Envio.OK, "{\"ok\":true,\"servidor\":1791230000000,\"estado\":\"terminada\"}")))
        assertEquals(Reaccion.JORNADA_CERRADA, Politica.trasLatir(Respuesta(Envio.OK, "{\"ok\":true,\"estado\": \"cancelada\"}")))
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta(Envio.OK, "{\"ok\":true,\"servidor\":1,\"estado\":\"en_curso\"}")))
        // El "iniciar" puede estar todavía en la cola sin señal: 'confirmada' no apaga nada.
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta(Envio.OK, "{\"ok\":true,\"estado\":\"confirmada\"}")))
        // Un servidor viejo que no contesta el estado tampoco.
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta(Envio.OK, "{\"ok\":true,\"servidor\":1}")))
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta(Envio.OK, null)))
    }

    @Test
    fun seApagaConEl410DelLatidoDeUnaJornadaTerminada() {
        // Terminada (también desde otro teléfono): el servidor no guarda el latido (410) y dice el estado.
        val r = Respuesta.de(410, "{\"error\":\"Tu jornada terminó: el teléfono ya no la sigue.\",\"estado\":\"terminada\"}")
        assertEquals(Envio.RECHAZADO, r.envio)
        assertEquals(Reaccion.JORNADA_CERRADA, Politica.trasLatir(r))
        // Otros rechazos no traen nada que apague el GPS.
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta.de(400, "{\"estado\":\"terminada\"}")))
        assertEquals(Reaccion.CODIGO_VENCIDO, Politica.trasLatir(Respuesta.de(401, null)))
        assertEquals(Reaccion.SEGUIR, Politica.trasLatir(Respuesta.de(503, null)))
        assertEquals(Reaccion.JORNADA_CERRADA, Politica.trasLatir(Respuesta.de(200, "{\"ok\":true,\"estado\":\"terminada\"}")))
    }

    @Test
    fun siNadieTocaTermineSeApagaAlCerrarElDia() {
        val finDelDia = ahora + 3_600_000
        assertFalse(Politica.vencioElDia(finDelDia, ahora))
        assertTrue(Politica.vencioElDia(finDelDia, finDelDia))
        assertTrue(Politica.vencioElDia(finDelDia, finDelDia + 1))
    }

    @Test
    fun elPermisoDadoDespuesDesdeAjustesPrendeElGpsAlVolverALaApp() {
        // Jornada en curso, el servicio no arrancó por falta de permiso; el chofer lo da en Ajustes y vuelve.
        assertTrue(Politica.hayQueArrancar(activo = true, corriendo = false, puedeMedir = true, vencio = false))
        // Todavía sin permiso, ya corriendo, sin jornada o con el día cerrado: nada.
        assertFalse(Politica.hayQueArrancar(activo = true, corriendo = false, puedeMedir = false, vencio = false))
        assertFalse(Politica.hayQueArrancar(activo = true, corriendo = true, puedeMedir = true, vencio = false))
        assertFalse(Politica.hayQueArrancar(activo = false, corriendo = false, puedeMedir = true, vencio = false))
        assertFalse(Politica.hayQueArrancar(activo = true, corriendo = false, puedeMedir = true, vencio = true))
    }

    @Test
    fun conLaUbicacionAproximadaArrancaYPideLaPrecisa() {
        // Android 12+: "mientras se usa" con "aproximada" = COARSE sí, FINE no.
        assertTrue(Politica.puedeMedir(fino = false, grueso = true))
        assertEquals("aproximada", Politica.permiso(fino = false, grueso = true, bloqueado = false))
        assertEquals("aproximada", Politica.permiso(fino = false, grueso = true, bloqueado = true))
        assertEquals("concedido", Politica.permiso(fino = true, grueso = true, bloqueado = false))
        // Dos "No permitir": Android ya no pregunta, hay que mandarlo a Ajustes.
        assertEquals("denegado", Politica.permiso(fino = false, grueso = false, bloqueado = true))
        assertEquals("preguntar", Politica.permiso(fino = false, grueso = false, bloqueado = false))
        assertFalse(Politica.puedeMedir(fino = false, grueso = false))
    }

    @Test
    fun alReiniciarElTelefonoEnPlenaJornadaSeRetomaOSeAvisa() {
        val finDelDia = ahora + 3_600_000
        assertTrue(Politica.hayQueRetomar(activo = true, hasta = finDelDia, ahora = ahora))
        // Sin jornada registrándose (tocó Terminé) o con el día ya cerrado: nada que retomar.
        assertFalse(Politica.hayQueRetomar(activo = false, hasta = finDelDia, ahora = ahora))
        assertFalse(Politica.hayQueRetomar(activo = true, hasta = finDelDia, ahora = finDelDia + 1))
        // Hasta Android 10 vuelve solo; desde 11 el GPS no llega a un servicio prendido desde atrás: se avisa.
        assertTrue(Politica.retomaSolo(sdk = 29, puedeMedir = true))
        assertFalse(Politica.retomaSolo(sdk = 30, puedeMedir = true))
        assertFalse(Politica.retomaSolo(sdk = 34, puedeMedir = true))
        assertFalse(Politica.retomaSolo(sdk = 29, puedeMedir = false))
    }

    @Test
    fun unaJornadaGuardadaPorElApkAnteriorNoQuedaSinTope() {
        val hora = 3_600_000L
        // Sin `hasta` no se sabe hasta cuándo: no se retoma ni se arranca (antes era "sin tope", para siempre).
        assertTrue(Politica.vencioElDia(0, ahora))
        assertFalse(Politica.hayQueRetomar(activo = true, hasta = 0, ahora = ahora))
        assertFalse(Politica.hayQueArrancar(activo = true, corriendo = false, puedeMedir = true, vencio = Politica.vencioElDia(0, ahora)))
        // Se actualizó la app en plena jornada (el último punto es de hace un rato): se retoma, con tope.
        val enPlenaJornada = Politica.hastaHeredado(ahora - 10 * 60_000)
        assertTrue(Politica.hayQueRetomar(activo = true, hasta = enPlenaJornada, ahora = ahora))
        assertTrue(Politica.vencioElDia(enPlenaJornada, ahora + 16 * hora))
        // Una jornada de hace días que nadie terminó: no vuelve a prender el GPS.
        assertFalse(Politica.hayQueRetomar(activo = true, hasta = Politica.hastaHeredado(ahora - 3 * 24 * hora), ahora = ahora))
        // Nunca registró nada.
        assertEquals(0L, Politica.hastaHeredado(null))
        assertEquals(0L, Politica.hastaHeredado(0))
        assertFalse(Politica.hayQueRetomar(activo = true, hasta = Politica.hastaHeredado(null), ahora = ahora))
    }

    @Test
    fun sinFechaDeLaJornadaHayUnTopeIgual() {
        val hasta = Politica.hasta(null, ahora)
        assertEquals(ahora + Politica.TOPE_SIN_HASTA_MS, hasta)
        assertTrue(Politica.vencioElDia(hasta, ahora + 17L * 3_600_000))
        assertEquals(ahora + 5, Politica.hasta(ahora + 5, ahora))
        assertEquals(ahora + Politica.TOPE_SIN_HASTA_MS, Politica.hasta(0, ahora))
    }
}
