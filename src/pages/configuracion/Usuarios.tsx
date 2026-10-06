/**
 * Usuarios (sólo admin): crear con una contraseña al azar que se muestra una vez, resetearla,
 * cambiar el rol y desactivar. Los choferes no tienen usuario: entran con el código de su jornada.
 */
import { Check, Copy, KeyRound, Plus, ShieldCheck, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { patch, post } from '@/lib/api'
import { useSesion } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { useDatos } from '@/lib/useDatos'
import { Boton } from '@/ui/Boton'
import { Campo, Etiqueta, Selector } from '@/ui/Campo'
import { confirmar, Dialogo } from '@/ui/Dialogo'
import { Cargando, MensajeError } from '@/ui/Estados'
import { Insignia } from '@/ui/Insignia'
import { Bloque } from './Configuracion'

type Rol = 'admin' | 'analista' | 'monitor'
type UsuarioT = { id: number; usuario: string; nombre: string; rol: Rol; activo: boolean; creado: string; ultimoIngreso: string | null }

const ROLES: Record<Rol, { nombre: string; detalle: string }> = {
  admin: { nombre: 'Admin', detalle: 'Todo, incluidos los usuarios.' },
  analista: { nombre: 'Analista', detalle: 'Planifica, edita destinos, flota y parámetros.' },
  monitor: { nombre: 'Monitor', detalle: 'Sólo mira.' },
}

function cuando(iso: string | null): string {
  if (!iso) return 'nunca'
  const d = new Date(iso)
  return d.toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function Usuarios() {
  const { usuario: yo } = useSesion()
  const { datos, error, recargar } = useDatos<UsuarioT[]>('/api/usuarios')
  const [creando, setCreando] = useState(false)
  const [clave, setClave] = useState<{ usuario: string; contrasena: string; nuevo: boolean } | null>(null)

  if (error) return <MensajeError>{error}</MensajeError>
  if (!datos) return <Cargando />

  const cambiar = async (u: UsuarioT, c: Partial<Pick<UsuarioT, 'rol' | 'activo' | 'nombre'>>) => {
    try {
      await patch(`/api/usuarios/${u.id}`, c)
      toast.success(c.activo === false ? `${u.usuario} desactivado (se cerraron sus sesiones)` : 'Guardado')
      void recargar()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const resetear = async (u: UsuarioT) => {
    if (!(await confirmar({ titulo: `¿Contraseña nueva para ${u.usuario}?`, descripcion: 'La actual deja de andar y se cierran sus sesiones.', aceptar: 'Generar contraseña', peligro: true }))) return
    try {
      const r = await post<{ contrasena: string }>(`/api/usuarios/${u.id}/contrasena`)
      setClave({ usuario: u.usuario, contrasena: r.contrasena, nuevo: false })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="space-y-5">
      <Bloque
        titulo="Usuarios"
        bajada="Los choferes no tienen usuario: entran con el código de 6 números de su jornada."
        derecha={
          <Boton variante="primario" icono={<UserPlus className="size-4" />} onClick={() => setCreando(true)}>
            Nuevo usuario
          </Boton>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="text-left text-xs text-tenue">
                <th className="pb-2 font-medium">Usuario</th>
                <th className="pb-2 font-medium">Rol</th>
                <th className="pb-2 font-medium">Último ingreso</th>
                <th className="pb-2 font-medium">Activo</th>
                <th className="pb-2" />
              </tr>
            </thead>
            <tbody>
              {datos.map((u) => {
                const soyYo = u.id === yo?.id
                return (
                  <tr key={u.id} className={cn('border-t border-borde/70', !u.activo && 'opacity-60')}>
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center gap-2.5">
                        <span className="flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-magenta to-naranja text-xs font-semibold text-white">{u.nombre.slice(0, 1).toUpperCase()}</span>
                        <div>
                          <div className="font-medium">
                            {u.nombre} {soyYo && <Insignia tono="magenta">vos</Insignia>}
                          </div>
                          <div className="text-xs text-tenue">{u.usuario}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Selector className="h-9 w-36" value={u.rol} disabled={soyYo} aria-label={`Rol de ${u.usuario}`} onChange={(e) => void cambiar(u, { rol: e.target.value as Rol })}>
                        {(Object.keys(ROLES) as Rol[]).map((r) => (
                          <option key={r} value={r}>
                            {ROLES[r].nombre}
                          </option>
                        ))}
                      </Selector>
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-suave">{cuando(u.ultimoIngreso)}</td>
                    <td className="py-2.5 pr-3">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={u.activo}
                        aria-label={`${u.usuario} activo`}
                        disabled={soyYo}
                        onClick={() => void cambiar(u, { activo: !u.activo })}
                        className={cn('relative h-5 w-9 rounded-full transition disabled:opacity-50', u.activo ? 'bg-verde' : 'bg-superficie-2 ring-1 ring-borde')}
                      >
                        <span className={cn('absolute top-0.5 size-4 rounded-full bg-white shadow transition-all', u.activo ? 'left-[18px]' : 'left-0.5')} />
                      </button>
                    </td>
                    <td className="py-2.5 text-right">
                      {/* La propia no: generarla te cerraría la sesión. */}
                      {!soyYo && (
                        <Boton tamano="sm" variante="fantasma" icono={<KeyRound className="size-3.5" />} onClick={() => void resetear(u)}>
                          Nueva contraseña
                        </Boton>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          {(Object.keys(ROLES) as Rol[]).map((r) => (
            <div key={r} className="flex items-start gap-2 rounded-xl bg-superficie-2/50 px-3 py-2 text-xs">
              <ShieldCheck className="mt-0.5 size-3.5 text-celeste" />
              <span>
                <b>{ROLES[r].nombre}:</b> <span className="text-suave">{ROLES[r].detalle}</span>
              </span>
            </div>
          ))}
        </div>
      </Bloque>
      {creando && (
        <NuevoUsuario
          alCerrar={() => setCreando(false)}
          alCrear={(usuario, contrasena) => {
            setCreando(false)
            setClave({ usuario, contrasena, nuevo: true })
            void recargar()
          }}
        />
      )}
      {clave && <ContrasenaUnaVez {...clave} alCerrar={() => setClave(null)} />}
    </div>
  )
}

function NuevoUsuario({ alCerrar, alCrear }: { alCerrar: () => void; alCrear: (usuario: string, contrasena: string) => void }) {
  const [usuario, setUsuario] = useState('')
  const [nombre, setNombre] = useState('')
  const [rol, setRol] = useState<Rol>('analista')
  const [enviando, setEnviando] = useState(false)
  const crear = async () => {
    setEnviando(true)
    try {
      const r = await post<{ usuario: { usuario: string }; contrasena: string }>('/api/usuarios', { usuario, nombre, rol })
      alCrear(r.usuario.usuario, r.contrasena)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setEnviando(false)
    }
  }
  return (
    <Dialogo
      abierto
      alCambiar={(a) => !a && alCerrar()}
      titulo="Nuevo usuario"
      descripcion="La contraseña se genera al azar y se muestra una sola vez."
      pie={
        <>
          <Boton variante="fantasma" onClick={alCerrar}>
            Cancelar
          </Boton>
          <Boton variante="primario" icono={<Plus className="size-4" />} cargando={enviando} disabled={!usuario.trim() || !nombre.trim()} onClick={() => void crear()}>
            Crear
          </Boton>
        </>
      }
    >
      <div className="space-y-3">
        <label className="block">
          <Etiqueta ayuda="en minúsculas, sin espacios">Usuario</Etiqueta>
          <Campo autoFocus value={usuario} placeholder="ej. valentin" onChange={(e) => setUsuario(e.target.value.toLowerCase().replace(/\s/g, ''))} />
        </label>
        <label className="block">
          <Etiqueta>Nombre</Etiqueta>
          <Campo value={nombre} placeholder="ej. Valentín" onChange={(e) => setNombre(e.target.value)} />
        </label>
        <div>
          <Etiqueta>Rol</Etiqueta>
          <div className="grid gap-2 sm:grid-cols-3">
            {(Object.keys(ROLES) as Rol[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRol(r)}
                aria-pressed={rol === r}
                className={cn('rounded-xl border p-3 text-left text-xs transition', rol === r ? 'border-magenta bg-magenta/10' : 'border-borde hover:bg-superficie-2')}
              >
                <div className="mb-0.5 flex items-center justify-between text-sm font-semibold">
                  {ROLES[r].nombre}
                  {rol === r && <Check className="size-4 text-magenta" />}
                </div>
                <div className="text-suave">{ROLES[r].detalle}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </Dialogo>
  )
}

function ContrasenaUnaVez({ usuario, contrasena, nuevo, alCerrar }: { usuario: string; contrasena: string; nuevo: boolean; alCerrar: () => void }) {
  const [copiada, setCopiada] = useState(false)
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(contrasena)
      setCopiada(true)
    } catch {
      toast.error('No pude copiarla: seleccionala y copiala a mano.')
    }
  }
  return (
    <Dialogo
      abierto
      alCambiar={(a) => !a && alCerrar()}
      titulo={nuevo ? `Usuario ${usuario} creado` : `Contraseña nueva de ${usuario}`}
      descripcion="Pasásela por un canal seguro. No se vuelve a mostrar: si se pierde, generá otra."
      pie={
        <Boton variante="primario" onClick={alCerrar}>
          Listo
        </Boton>
      }
    >
      <div className="flex items-center gap-2 rounded-xl border border-borde bg-superficie-2/70 p-3">
        <code className="flex-1 font-mono text-lg tracking-wider select-all">{contrasena}</code>
        <Boton variante={copiada ? 'exito' : 'secundario'} icono={copiada ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={() => void copiar()}>
          {copiada ? 'Copiada' : 'Copiar'}
        </Boton>
      </div>
    </Dialogo>
  )
}
