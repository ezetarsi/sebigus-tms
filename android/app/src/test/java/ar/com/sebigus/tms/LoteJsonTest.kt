package ar.com.sebigus.tms

import org.junit.Assert.assertEquals
import org.junit.Test

/** El lote que manda el servicio tiene que ser exactamente lo que valida /api/chofer/posiciones. */
class LoteJsonTest {
    @Test
    fun armaElLoteConLosCamposOpcionales() {
        val json = LoteJson.armar(
            listOf(
                Posicion(jornadaId = 7, ts = 1_791_230_000_000, lat = -34.6705, lng = -58.4195, precision = 8.5f, velocidad = 10f, rumbo = 270f, bateria = 81),
                Posicion(jornadaId = 7, ts = 1_791_230_015_000, lat = -34.66, lng = -58.41, precision = null, velocidad = null, rumbo = null, bateria = null),
            ),
        )
        assertEquals(
            "{\"posiciones\":[" +
                "{\"ts\":1791230000000,\"lat\":-34.6705,\"lng\":-58.4195,\"precision\":8.5,\"velocidad\":10,\"rumbo\":270,\"bateria\":81}," +
                "{\"ts\":1791230015000,\"lat\":-34.66,\"lng\":-58.41}" +
                "]}",
            json,
        )
    }

    @Test
    fun loteVacio() {
        assertEquals("{\"posiciones\":[]}", LoteJson.armar(emptyList()))
    }
}
