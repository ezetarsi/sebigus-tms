package ar.com.sebigus.tms

/** Por qué dejó de registrar el recorrido (la web lo muestra; lo lee de Rastreo.estado()). */
object Fin {
    /** El chofer tocó Terminé (o entró con otro código). */
    const val TERMINADA = "terminada"

    /** El token del dispositivo ya no vale (401): hay que volver a ingresar el código. */
    const val CODIGO_VENCIDO = "codigo_vencido"

    /** Pasó el día de la jornada y nadie tocó Terminé. */
    const val FIN_DEL_DIA = "fin_del_dia"

    /** El servidor dice que la jornada ya terminó (p. ej. la terminaron desde otro teléfono). */
    const val CERRADA = "cerrada"
}

/** Qué hace el servicio después de mandar puntos o de latir. */
enum class Reaccion {
    /** Todo bien (o sin señal: queda guardado y se reintenta). */
    SEGUIR,

    /** El token no vale más: se deja de medir y se avisa (reintentar sólo gasta datos y batería). */
    CODIGO_VENCIDO,

    /** La jornada ya terminó en el servidor: se deja de medir, se manda lo que quedó y se apaga. */
    JORNADA_CERRADA,
}

/**
 * Cuándo el GPS deja de registrar solo, sin que nadie toque Terminé, y qué hacer con los permisos.
 * Sin nada de Android para poder probarlo en la JVM.
 */
object Politica {
    /** Si la web no dice hasta cuándo (no debería pasar), un tope para que nunca quede prendido días. */
    const val TOPE_SIN_HASTA_MS = 16L * 60 * 60 * 1000

    /** Hasta cuándo se registra: lo que manda la web (el cierre del día de la jornada) o el tope. */
    fun hasta(pedido: Long?, ahora: Long): Long = pedido?.takeIf { it > 0 } ?: (ahora + TOPE_SIN_HASTA_MS)

    /**
     * Una jornada guardada por el APK anterior no tiene `hasta`: se le pone el tope contado desde lo
     * último que registró (el último punto o el último envío). Así una actualización en plena jornada
     * la retoma, y una de hace días no vuelve a prender el GPS. Sin nada registrado: 0 (vencida).
     */
    fun hastaHeredado(ultimaActividad: Long?): Long = ultimaActividad?.takeIf { it > 0 }?.let { it + TOPE_SIN_HASTA_MS } ?: 0L

    /** `hasta` 0 = no se sabe hasta cuándo: se toma como vencido (nunca queda prendido sin tope). */
    fun vencioElDia(hasta: Long, ahora: Long): Boolean = hasta <= 0 || ahora >= hasta

    private val ESTADO = Regex("\"estado\"\\s*:\\s*\"([a-z_]+)\"")

    fun trasEnviar(r: ResultadoVaciado): Reaccion = if (r == ResultadoVaciado.TOKEN_VENCIDO) Reaccion.CODIGO_VENCIDO else Reaccion.SEGUIR

    fun trasLatir(r: Respuesta): Reaccion = when {
        r.envio == Envio.TOKEN_VENCIDO -> Reaccion.CODIGO_VENCIDO
        jornadaCerrada(r.cuerpo) -> Reaccion.JORNADA_CERRADA
        else -> Reaccion.SEGUIR
    }

    /** Con la ubicación precisa o la aproximada el servicio puede andar (con la aproximada, sólo latidos). */
    fun puedeMedir(fino: Boolean, grueso: Boolean): Boolean = fino || grueso

    /** El permiso como lo ve la web: concedido, aproximada (falta la precisa), denegado (hay que ir a Ajustes) o preguntar. */
    fun permiso(fino: Boolean, grueso: Boolean, bloqueado: Boolean): String = when {
        fino -> "concedido"
        grueso -> "aproximada"
        bloqueado -> "denegado"
        else -> "preguntar"
    }

    /** Al volver a la app: había una jornada registrándose, el servicio no está corriendo y ahora hay permiso. */
    fun hayQueArrancar(activo: Boolean, corriendo: Boolean, puedeMedir: Boolean, vencio: Boolean): Boolean =
        activo && !corriendo && puedeMedir && !vencio

    /** Al prender el teléfono o actualizar la app: había una jornada registrándose y su día no cerró. */
    fun hayQueRetomar(activo: Boolean, hasta: Long, ahora: Long): Boolean = activo && !vencioElDia(hasta, ahora)

    /**
     * ¿Se puede volver a prender solo, sin que el chofer abra la app? Hasta Android 10 sí. Desde Android
     * 11 un servicio de ubicación prendido desde atrás no recibe el GPS con el permiso "mientras se usa"
     * (y desde 14 ni arranca): hay que avisarle que abra la app.
     */
    fun retomaSolo(sdk: Int, puedeMedir: Boolean): Boolean = puedeMedir && sdk < 30

    /** La respuesta del latido ({ ok, servidor, estado }) dice que la jornada ya no está en curso. */
    fun jornadaCerrada(respuestaLatido: String?): Boolean {
        val estado = respuestaLatido?.let { ESTADO.find(it)?.groupValues?.get(1) } ?: return false
        // 'confirmada' no: puede llegar antes que el "iniciar" que quedó en la cola sin señal.
        return estado == "terminada" || estado == "cancelada"
    }
}
