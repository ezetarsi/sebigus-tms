package ar.com.sebigus.tms

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

/** Un punto del GPS tal como lo guarda el teléfono y lo recibe /api/chofer/posiciones. */
data class Posicion(
    val id: Long = 0,
    val jornadaId: Int,
    /** Milisegundos (hora del teléfono). */
    val ts: Long,
    val lat: Double,
    val lng: Double,
    val precision: Float?,
    /** m/s */
    val velocidad: Float?,
    val rumbo: Float?,
    val bateria: Int?,
)

/**
 * Lo que necesita el servicio para trabajar solo (aunque Android lo mate y lo vuelva a crear): a qué
 * API habla, con qué token y de qué jornada. Lo deja el plugin al tocar "Iniciar".
 */
object ConfigRastreo {
    private const val PREFS = "rastreo"

    /** `hasta`: milisegundos en que se deja de registrar solo (el cierre del día de la jornada; 0 = no se sabe: vencido). */
    data class Datos(val api: String, val token: String, val jornadaId: Int, val intervaloSeg: Int, val activo: Boolean, val hasta: Long = 0L)

    fun leer(ctx: Context): Datos? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val api = p.getString("api", null) ?: return null
        val token = p.getString("token", null) ?: return null
        val hasta = if (p.contains("hasta")) p.getLong("hasta", 0L) else heredarHasta(ctx)
        return Datos(api, token, p.getInt("jornadaId", 0), p.getInt("intervaloSeg", 15), p.getBoolean("activo", false), hasta)
    }

    /**
     * La jornada la guardó el APK anterior (sin `hasta`): se le pone un tope contado desde lo último que
     * registró y se guarda, para que no se corra con cada punto nuevo (ver Politica.hastaHeredado).
     */
    @Synchronized
    private fun heredarHasta(ctx: Context): Long {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        // Mientras tanto pudo llegar un "iniciar" con el suyo.
        if (p.contains("hasta")) return p.getLong("hasta", 0L)
        val ultima = maxOf(p.getLong("ultTs", 0L), p.getLong("ultimoEnvio", 0L))
        val hasta = Politica.hastaHeredado(ultima)
        p.edit().putLong("hasta", hasta).commit()
        return hasta
    }

    /** Guarda la jornada que se registra (y borra el motivo del último fin). */
    @Synchronized
    fun guardar(ctx: Context, d: Datos) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("api", d.api)
            .putString("token", d.token)
            .putInt("jornadaId", d.jornadaId)
            .putInt("intervaloSeg", d.intervaloSeg)
            .putBoolean("activo", d.activo)
            .putLong("hasta", d.hasta)
            .remove("fin")
            .commit()
    }

    /**
     * Deja de registrar y anota por qué (ver Fin). Con `token`, sólo si la jornada cargada sigue siendo la
     * de ese token: si mientras tanto el chofer ingresó otro código, ésa sigue.
     */
    @Synchronized
    fun anotarFin(ctx: Context, fin: String, token: String? = null) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (token != null && p.getString("token", null) != token) return
        p.edit().putBoolean("activo", false).putString("fin", fin).commit()
    }

    fun fin(ctx: Context): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("fin", null)

    fun anotarEnvio(ctx: Context, ms: Long) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("ultimoEnvio", ms).apply()
    }

    fun ultimoEnvio(ctx: Context): Long? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("ultimoEnvio", 0L).takeIf { it > 0 }

    fun anotarPosicion(ctx: Context, p: Posicion) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong("ultTs", p.ts)
            .putString("ultLat", p.lat.toString())
            .putString("ultLng", p.lng.toString())
            .apply()
    }

    fun ultimaPosicion(ctx: Context): Triple<Long, Double, Double>? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ts = p.getLong("ultTs", 0L).takeIf { it > 0 } ?: return null
        val lat = p.getString("ultLat", null)?.toDoubleOrNull() ?: return null
        val lng = p.getString("ultLng", null)?.toDoubleOrNull() ?: return null
        return Triple(ts, lat, lng)
    }
}

/**
 * Las posiciones que todavía no llegaron al servidor (SQLite del teléfono: sobreviven sin señal y a un
 * reinicio), y el token con el que se manda lo de cada jornada.
 */
class PosicionesDb(private val ctx: Context) : SQLiteOpenHelper(ctx, "posiciones.db", null, 2), ColaPosiciones {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE pos (id INTEGER PRIMARY KEY AUTOINCREMENT, jornada INTEGER NOT NULL, ts INTEGER NOT NULL, " +
                "lat REAL NOT NULL, lng REAL NOT NULL, precision REAL, velocidad REAL, rumbo REAL, bateria INTEGER)",
        )
        db.execSQL("CREATE INDEX pos_jornada ON pos (jornada, id)")
        crearCredenciales(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            crearCredenciales(db)
            // Lo que quedó de la versión anterior es de la jornada del código cargado: sale con ese token.
            ConfigRastreo.leer(ctx)?.let { c ->
                db.insertWithOnConflict("credencial", null, credencialValores(c.jornadaId, c.api, c.token), SQLiteDatabase.CONFLICT_REPLACE)
            }
        }
    }

    private fun crearCredenciales(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS credencial (jornada INTEGER PRIMARY KEY, api TEXT NOT NULL, token TEXT NOT NULL)")
    }

    private fun credencialValores(jornadaId: Int, api: String, token: String) = ContentValues().apply {
        put("jornada", jornadaId)
        put("api", api)
        put("token", token)
    }

    @Synchronized
    fun insertar(p: Posicion) {
        val v = ContentValues().apply {
            put("jornada", p.jornadaId)
            put("ts", p.ts)
            put("lat", p.lat)
            put("lng", p.lng)
            p.precision?.let { put("precision", it) }
            p.velocidad?.let { put("velocidad", it) }
            p.rumbo?.let { put("rumbo", it) }
            p.bateria?.let { put("bateria", it) }
        }
        writableDatabase.insert("pos", null, v)
    }

    @Synchronized
    override fun leer(jornadaId: Int, max: Int): List<Posicion> {
        val out = ArrayList<Posicion>()
        readableDatabase.rawQuery(
            "SELECT id, jornada, ts, lat, lng, precision, velocidad, rumbo, bateria FROM pos WHERE jornada = ? ORDER BY id LIMIT ?",
            arrayOf(jornadaId.toString(), max.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    Posicion(
                        id = c.getLong(0),
                        jornadaId = c.getInt(1),
                        ts = c.getLong(2),
                        lat = c.getDouble(3),
                        lng = c.getDouble(4),
                        precision = if (c.isNull(5)) null else c.getFloat(5),
                        velocidad = if (c.isNull(6)) null else c.getFloat(6),
                        rumbo = if (c.isNull(7)) null else c.getFloat(7),
                        bateria = if (c.isNull(8)) null else c.getInt(8),
                    ),
                )
            }
        }
        return out
    }

    @Synchronized
    override fun borrarHasta(jornadaId: Int, id: Long) {
        writableDatabase.delete("pos", "jornada = ? AND id <= ?", arrayOf(jornadaId.toString(), id.toString()))
    }

    @Synchronized
    override fun jornadasConPendientes(): List<Int> {
        val out = ArrayList<Int>()
        readableDatabase.rawQuery("SELECT DISTINCT jornada FROM pos ORDER BY jornada", null).use { c ->
            while (c.moveToNext()) out.add(c.getInt(0))
        }
        return out
    }

    /** El token de cada jornada lo deja el plugin al iniciar (y lo cambia si el chofer vuelve a ingresar el código). */
    @Synchronized
    fun guardarCredencial(jornadaId: Int, api: String, token: String) {
        writableDatabase.insertWithOnConflict("credencial", null, credencialValores(jornadaId, api, token), SQLiteDatabase.CONFLICT_REPLACE)
    }

    @Synchronized
    override fun credencial(jornadaId: Int): Credencial? =
        readableDatabase.rawQuery("SELECT api, token FROM credencial WHERE jornada = ?", arrayOf(jornadaId.toString())).use { c ->
            if (c.moveToFirst()) Credencial(c.getString(0), c.getString(1)) else null
        }

    @Synchronized
    override fun borrarJornada(jornadaId: Int) {
        val db = writableDatabase
        db.delete("pos", "jornada = ?", arrayOf(jornadaId.toString()))
        db.delete("credencial", "jornada = ?", arrayOf(jornadaId.toString()))
    }

    /**
     * Tope de seguridad: un punto de hace más de unos días ya no lo acepta ningún token (vencen a las 36 h),
     * y los tokens de jornadas sin nada pendiente (salvo la actual) no sirven más.
     */
    @Synchronized
    fun podar(antesDe: Long, actual: Int?) {
        val db = writableDatabase
        db.delete("pos", "ts < ?", arrayOf(antesDe.toString()))
        db.delete(
            "credencial",
            "jornada <> ? AND jornada NOT IN (SELECT DISTINCT jornada FROM pos)",
            arrayOf((actual ?: Int.MIN_VALUE).toString()),
        )
    }

    @Synchronized
    fun contar(jornadaId: Int): Int =
        readableDatabase.rawQuery("SELECT count(*) FROM pos WHERE jornada = ?", arrayOf(jornadaId.toString())).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }

    @Synchronized
    fun contarTodo(): Int = readableDatabase.rawQuery("SELECT count(*) FROM pos", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
}

/** El cuerpo que espera POST /api/chofer/posiciones. Sin org.json para poder probarlo en la JVM. */
object LoteJson {
    fun armar(ps: List<Posicion>): String {
        val sb = StringBuilder("{\"posiciones\":[")
        ps.forEachIndexed { i, p ->
            if (i > 0) sb.append(',')
            sb.append("{\"ts\":").append(p.ts)
            sb.append(",\"lat\":").append(num(p.lat))
            sb.append(",\"lng\":").append(num(p.lng))
            p.precision?.let { sb.append(",\"precision\":").append(num(it.toDouble())) }
            p.velocidad?.let { sb.append(",\"velocidad\":").append(num(it.toDouble())) }
            p.rumbo?.let { sb.append(",\"rumbo\":").append(num(it.toDouble())) }
            p.bateria?.let { sb.append(",\"bateria\":").append(it) }
            sb.append('}')
        }
        return sb.append("]}").toString()
    }

    private fun num(d: Double): String = if (d.isFinite()) String.format(Locale.ROOT, "%.7f", d).trimEnd('0').trimEnd('.') else "0"
}

/** Resultado de mandar un lote. */
enum class Envio { OK, SIN_CONEXION, TOKEN_VENCIDO, RECHAZADO }

/**
 * El resultado y lo que contestó el servidor: si fue 2xx, o un 410 (la jornada terminó: el latido no se guarda y
 * dice el estado, con el que el servicio se apaga; un lote de posiciones con 410 ya dejó guardado lo de antes del fin).
 */
data class Respuesta(val envio: Envio, val cuerpo: String?) {
    companion object {
        fun de(code: Int, cuerpo: String?): Respuesta {
            val envio = when (code) {
                in 200..299 -> Envio.OK
                401 -> Envio.TOKEN_VENCIDO
                408, 429 -> Envio.SIN_CONEXION
                in 400..499 -> Envio.RECHAZADO
                else -> if (code >= 500) Envio.SIN_CONEXION else Envio.RECHAZADO
            }
            return Respuesta(envio, if (envio == Envio.OK || code == 410) cuerpo else null)
        }
    }
}

/** El latido que espera POST /api/chofer/latido (cada ~60 s, aunque esté quieto). */
data class Latido(
    val ts: Long,
    val bateria: Int?,
    val cargando: Boolean?,
    val red: String?,
    val gps: Boolean?,
    val primerPlano: Boolean?,
    val version: String?,
) {
    fun json(): String {
        val sb = StringBuilder("{\"ts\":").append(ts).append(",\"app\":\"android\"")
        bateria?.let { sb.append(",\"bateria\":").append(it) }
        cargando?.let { sb.append(",\"cargando\":").append(it) }
        red?.let { sb.append(",\"red\":\"").append(it.filter { c -> c.isLetterOrDigit() }).append('\"') }
        gps?.let { sb.append(",\"gps\":").append(it) }
        primerPlano?.let { sb.append(",\"primerPlano\":").append(it) }
        version?.let { sb.append(",\"version\":\"").append(it.filter { c -> c.isLetterOrDigit() || c == '.' || c == '-' }).append('\"') }
        return sb.append('}').toString()
    }
}

/**
 * HTTP con la API. POST cortos que reusan la conexión (keep-alive): con un punto cada 3–5 s la
 * demora la pone el intervalo, no el pedido, así que no hace falta una conexión persistente.
 */
object ApiRastreo {
    fun mandar(api: String, token: String, ps: List<Posicion>): Envio = post("$api/api/chofer/posiciones", token, LoteJson.armar(ps)).envio

    /** El latido contesta el estado de la jornada: { ok, servidor, estado }, o 410 { error, estado } si ya terminó. */
    fun latir(api: String, token: String, l: Latido): Respuesta = post("$api/api/chofer/latido", token, l.json())

    private fun post(url: String, token: String, cuerpo: String): Respuesta {
        return try {
            val con = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 15_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Chofer $token")
            }
            con.outputStream.use { it.write(cuerpo.toByteArray(Charsets.UTF_8)) }
            val code = con.responseCode
            // Leer y cerrar la respuesta deja la conexión lista para el próximo envío.
            val leido = runCatching { (if (code < 400) con.inputStream else con.errorStream)?.use { it.readBytes() } }.getOrNull()
            Respuesta.de(code, leido?.toString(Charsets.UTF_8))
        } catch (e: IOException) {
            Respuesta(Envio.SIN_CONEXION, null)
        }
    }
}
