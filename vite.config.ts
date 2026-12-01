import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const resolvePath = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

/**
 * 基准集落盘口。
 *
 * 浏览器里的 IndexedDB 只有页面自己看得见，想取出来得靠人点导出。开发期加这条
 * 通道，页面每存一段就顺手 POST 一份过来，直接写进项目目录——agent 可以直接读文件，
 * 不用去浏览器存储里挖，也不怕页面被关掉。
 *
 * 只在 dev server 上挂，生产构建没有这个端点。
 */
function benchSinkPlugin(): Plugin {
  return {
    name: 'humblox-bench-sink',
    configureServer(server) {
      server.middlewares.use('/__bench/save', (request, response) => {
        if (request.method !== 'POST') {
          response.statusCode = 405
          response.end('只接受 POST')
          return
        }

        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              index?: number
              group?: string
              audioBase64?: string
              [key: string]: unknown
            }

            const outDir = resolvePath('./data/bench')
            mkdirSync(outDir, { recursive: true })

            const indexLabel = String(payload.index ?? 0).padStart(2, '0')
            const baseName = `${indexLabel}-${payload.group ?? 'unknown'}-${Date.now()}`

            if (typeof payload.audioBase64 === 'string' && payload.audioBase64.length > 0) {
              writeFileSync(join(outDir, `${baseName}.webm`), Buffer.from(payload.audioBase64, 'base64'))
            }

            const { audioBase64: _omit, ...meta } = payload
            writeFileSync(
              join(outDir, `${baseName}.json`),
              JSON.stringify(meta, null, 2),
              'utf8',
            )

            console.log(`[bench] 已落盘 ${baseName}`)
            response.setHeader('content-type', 'application/json')
            response.end(JSON.stringify({ ok: true, baseName }))
          } catch (error) {
            response.statusCode = 500
            response.setHeader('content-type', 'application/json')
            response.end(
              JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            )
          }
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), benchSinkPlugin()],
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
