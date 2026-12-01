import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const resolvePath = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

/**
 * 开发期的落盘通道：把录音和转谱结果写进项目目录，方便事后分析。
 *
 * 为什么需要它：页面的工程数据存在浏览器 IndexedDB 里，从外面读不出来。
 * 用户说「漏了很多音」的时候，我手里没有任何一段真实录音，只能拿公开数据集推测——
 * 而公开数据集是「唱歌」，不是「哼唱」。有了这条通道，他一录我就能分析。
 *
 * 只在 dev server 挂，生产构建没有这两个端点。
 */
function devSinkPlugin(): Plugin {
  return {
    name: 'humblox-dev-sink',
    configureServer(server) {
      const makeHandler =
        (folder: string, prefix: string) =>
        (request: IncomingMessage, response: ServerResponse): void => {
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

              const outDir = resolvePath(`./data/${folder}`)
              mkdirSync(outDir, { recursive: true })

              const baseName =
                typeof payload.group === 'string' && payload.group.length > 0
                  ? `${String(payload.index ?? 0).padStart(2, '0')}-${payload.group}-${Date.now()}`
                  : `${prefix}-${Date.now()}`

              if (typeof payload.audioBase64 === 'string' && payload.audioBase64.length > 0) {
                writeFileSync(
                  join(outDir, `${baseName}.webm`),
                  Buffer.from(payload.audioBase64, 'base64'),
                )
              }

              const { audioBase64: _omit, ...meta } = payload
              writeFileSync(join(outDir, `${baseName}.json`), JSON.stringify(meta, null, 2), 'utf8')

              console.log(`[sink] 已落盘 data/${folder}/${baseName}`)
              response.setHeader('content-type', 'application/json')
              response.end(JSON.stringify({ ok: true, baseName }))
            } catch (error) {
              response.statusCode = 500
              response.setHeader('content-type', 'application/json')
              response.end(
                JSON.stringify({
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                }),
              )
            }
          })
        }

      server.middlewares.use('/__bench/save', makeHandler('bench', 'take'))
      server.middlewares.use('/__studio/save', makeHandler('studio', 'take'))
    },
  }
}

export default defineConfig({
  plugins: [react(), devSinkPlugin()],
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
