import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const resolvePath = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@core': resolvePath('./src/core'),
      '@transcribe': resolvePath('./src/transcribe'),
      '@audio': resolvePath('./src/audio'),
      '@storage': resolvePath('./src/storage'),
      '@ui': resolvePath('./src/ui'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5273,
  },
  build: {
    target: 'es2022',
  },
})
