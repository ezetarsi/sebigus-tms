package ar.com.sebigus.tms

import org.junit.Assert.assertEquals
import org.junit.Test

/** El latido tiene que ser exactamente lo que valida /api/chofer/latido. */
class LatidoTest {
    @Test
    fun armaElLatido() {
        val l = Latido(ts = 1_791_230_000_000, bateria = 15, cargando = false, red = "celular", gps = false, primerPlano = true, version = "0.2.0")
        assertEquals(
            "{\"ts\":1791230000000,\"app\":\"android\",\"bateria\":15,\"cargando\":false,\"red\":\"celular\",\"gps\":false,\"primerPlano\":true,\"version\":\"0.2.0\"}",
            l.json(),
        )
    }

    @Test
    fun sinDatosOpcionales() {
        assertEquals("{\"ts\":1,\"app\":\"android\"}", Latido(1, null, null, null, null, null, null).json())
    }
}
