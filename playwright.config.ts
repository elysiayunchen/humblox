import { fileURLToPath } from 'node:url'
import { defineConfig } from '@playwright/test'

const PORT = 5273
const baseURL = `http://127.0.0.1:${PORT}`

/**
 * 确定性音频测试的底座（PLAN 6.8）。
 *
 * 用本机已装的 Chrome（channel: 'chrome'），不额外下载 Chromium——
 * 转谱是纯本地计算，测的就是真实浏览器里的 WebGL/CPU 后端表现。
 * 假麦克风开关留着给 M1 的录音链路测试用。
 *
 * 2026-12-10：Chrome 158 的假设备不再发固定蜂鸣——实测峰值 1.13
 * （说明在进声音），但音高读不到、转谱 0 个音。默认改成循环播放
 * 仓库里的《小星星》夹具，所有录音测试才有确定的旋律可断言。
 */
const fakeAudio = fileURLToPath(
  new URL('./tests/fixtures/synth/twinkle-44100.wav', import.meta.url),
)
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
        `--use-file-for-fake-audio-capture=${fakeAudio}`,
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
