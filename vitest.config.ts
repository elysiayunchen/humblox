import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

const resolvePath = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  test: {
    // core 是纯函数，node 环境足够跑；涉及 Web Audio 的测试走 Playwright 的确定性测试
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@core': resolvePath('./src/core'),
      '@transcribe': resolvePath('./src/transcribe'),
      '@audio': resolvePath('./src/audio'),
      '@storage': resolvePath('./src/storage'),
      '@ui': resolvePath('./src/ui'),
    },
  },
})
