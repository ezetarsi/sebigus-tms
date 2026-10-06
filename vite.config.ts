import fs from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, searchForWorkspaceRoot } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Puerto de la API en desarrollo (ver server/config.ts). No usar PORT: es el de Vite.
const API_PORT = Number(process.env.API_PORT ?? 8799)
const WEB_PORT = Number(process.env.WEB_PORT ?? 5190)
/**
 * Versión de este build: la app del chofer registra su service worker (public/sw-chofer.js) con ella en la URL, así
 * cada deploy instala uno nuevo que guarda la página nueva y borra lo de la versión anterior.
 */
const VERSION_WEB = process.env.VERSION_WEB ?? new Date().toISOString().replace(/\D/g, '').slice(0, 14)

export default defineConfig({
  define: { __VERSION_WEB__: JSON.stringify(VERSION_WEB) },
  // Caché de dependencias por copia de trabajo: los worktrees comparten node_modules (junction) y
  // con la caché ahí adentro un Vite le invalida las dependencias al otro ("Outdated Optimize Dep").
  cacheDir: 'data/.vite',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: WEB_PORT,
    strictPort: true,
    host: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${API_PORT}`, changeOrigin: false },
    },
    // En un worktree, node_modules es un junction al del repo principal: sin esto Vite no sirve las
    // fuentes (403) porque quedan fuera de la carpeta del proyecto.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), fs.realpathSync('node_modules')] },
    watch: { ignored: ['**/android/**', '**/dist-android/**', '**/data/**'] },
  },
  build: { outDir: 'dist', chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
})
