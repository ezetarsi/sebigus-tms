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

    data class Datos(val api: String, val token: String, val jornadaId: Int, val intervaloSeg: Int, val activo: Boolean)

    fun leer(ctx: Context): Datos? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val api = p.getString("api", null) ?: return null
        val token = p.getString("token", null) ?: return null
        return Datos(api, token, p.getInt("jornadaId", 0), p.getInt("intervaloSeg", 15), p.getBoolean("activo", false))
    }

    fun guardar(ctx: Context, d: Datos) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("api", d.api)
            .putString("token", d.token)
            .putInt("jornadaId", d.jornadaId)
            .putInt("intervaloSeg", d.intervaloSeg)
            .putBoolean("activo", d.activo)
            .apply()
    }

    fun desactivar(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("activo", false).apply()
    }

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

/** Las posiciones que todavía no llegaron al servidor (SQLite del teléfono: sobreviven sin señal y a un reinicio). */
class PosicionesDb(ctx: Context) : SQLiteOpenHelper(ctx, "posiciones.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE pos (id INTEGER PRIMARY KEY AUTOINCREMENT, jornada INTEGER NOT NULL, ts INTEGER NOT NULL, " +
                "lat REAL NOT NULL, lng REAL NOT NULL, precision REAL, velocidad REAL, rumbo REAL, bateria INTEGER)",
        )
        db.execSQL("CREATE INDEX pos_jornada ON pos (jornada, id)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {}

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
    fun leer(jornadaId: Int, max: Int): List<Posicion> {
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
    fun borrarHasta(jornadaId: Int, id: Long) {
        writableDatabase.delete("pos", "jornada = ? AND id <= ?", arrayOf(jornadaId.toString(), id.toString()))
    }

    /** Lo de otras jornadas (ya no se puede mandar con este token) se descarta. */
    @Synchronized
    fun borrarOtrasJornadas(jornadaId: Int) {
        writableDatabase.delete("pos", "jornada <> ?", arrayOf(jornadaId.toString()))
    }

    @Synchronized
    fun contar(jornadaId: Int): Int =
        readableDatabase.rawQuery("SELECT count(*) FROM pos WHERE jornada = ?", arrayOf(jornadaId.toString())).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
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

object ApiRastreo {
    fun mandar(api: String, token: String, ps: List<Posicion>): Envio {
        var con: HttpURLConnection? = null
        return try {
            con = (URL("$api/api/chofer/posiciones").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15_000
                readTimeout = 20_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Authorization", "Chofer $token")
            }
            con.outputStream.use { it.write(LoteJson.armar(ps).toByteArray(Charsets.UTF_8)) }
            when (val code = con.responseCode) {
                in 200..299 -> Envio.OK
                401 -> Envio.TOKEN_VENCIDO
                408, 429 -> Envio.SIN_CONEXION
                in 400..499 -> Envio.RECHAZADO
                else -> if (code >= 500) Envio.SIN_CONEXION else Envio.RECHAZADO
            }
        } catch (e: IOException) {
            Envio.SIN_CONEXION
        } finally {
            con?.disconnect()
        }
    }
}
