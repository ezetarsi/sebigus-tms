/**
 * Carga `.env` si existe (las variables ya definidas en el entorno tienen prioridad).
 */
import fs from 'node:fs'

export function loadDotEnv(file = '.env'): void {
  if (!fs.existsSync(file)) return
  const before = { ...process.env }
  process.loadEnvFile(file)
  for (const [k, v] of Object.entries(before)) process.env[k] = v
}
