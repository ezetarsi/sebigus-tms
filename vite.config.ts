import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Puerto de la API en desarrollo (ver server/config.ts). No usar PORT: es el de Vite.
const API_PORT = Number(process.env.API_PORT ?? 8799)
const WEB_PORT = Number(process.env.WEB_PORT ?? 5190)

export default defineConfig({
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
    watch: { ignored: ['**/android/**', '**/dist-android/**', '**/data/**'] },
  },
  build: { outDir: 'dist', chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
})
