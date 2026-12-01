import { defineConfig } from '@playwright/test'

const PORT = 5273
const baseURL = `http://127.0.0.1:${PORT}`

/**
 * 确定性音频测试的底座（PLAN 6.8）。
 *
 * 用本机已装的 Chrome（channel: 'chrome'），不额外下载 Chromium——
 * 转谱是纯本地计算，测的就是真实浏览器里的 WebGL/CPU 后端表现。
 * 假麦克风开关留着给 M1 的录音链路测试用。
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  expect: { timeout: 90_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    channel: 'chrome',
    headless: true,
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: {
    command: 'pnpm dev',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
})
