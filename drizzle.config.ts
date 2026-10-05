/**
 * drizzle-kit: `npm run db:generate` compara server/db/schema.ts con la última migración y genera
 * el SQL nuevo en server/db/migrations (se commitea). El servidor las aplica solo al arrancar.
 */
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './server/db/schema.ts',
  out: './server/db/migrations',
  strict: true,
  verbose: true,
})
