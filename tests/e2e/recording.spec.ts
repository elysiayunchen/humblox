import { expect, test } from '@playwright/test'

/**
 * 录音链路测试。
 *
 * 用 Chrome 的假麦克风设备（--use-fake-device-for-media-stream）走完整条路径：
 * getUserMedia → MediaRecorder → Blob → decodeAudioData → 转谱。
 * 这条链路最容易断在 decodeAudioData —— MediaRecorder 产出的是流式 WebM，
 * 缺 Duration 元数据，浏览器不一定肯解。
 */
test('假麦克风录音能走完转谱链路', async ({ page }) => {
  test.setTimeout(240_000)

  const logs: string[] = []
  page.on('console', (msg) => logs.push(`[${msg.type()}] ${msg.text()}`))
  page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`))

  await page.goto('/')
  await expect(page.getByTestId('engine-state')).toHaveAttribute('data-state', 'ready', {
    timeout: 120_000,
  })

  console.log('麦克风自检：', (await page.getByTestId('mic-env').textContent())?.trim())

  await page.getByRole('button', { name: '对着麦克风哼' }).click()
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: '停止录音' }).click()

  // 先把解码阶段的状态捞下来，断链就断在这里
  await page.waitForTimeout(600)
  console.log('停止后状态：', (await page.getByTestId('status').textContent())?.trim())

  await expect(page.getByTestId('status')).toContainText('识别出', { timeout: 90_000 })

  const rows = page.getByTestId('note-row')
  const count = await rows.count()
  console.log(`识别出 ${count} 个音符`)
  console.log('页面日志：', logs.length === 0 ? '无' : logs.join(' | '))

  expect(count).toBeGreaterThan(0)
})
