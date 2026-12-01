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

  await page.goto('/#/debug')
  await expect(page.getByTestId('engine-state')).toHaveAttribute('data-state', 'ready', {
    timeout: 120_000,
  })

  console.log('麦克风自检：', (await page.getByTestId('mic-env').textContent())?.trim())

  await page.getByRole('button', { name: '对着麦克风哼' }).click()
  await page.waitForTimeout(1200)

  // 监看器必须动起来：频谱是「麦克风有没有收到声音」的直接证据
  const monitor = page.getByTestId('audio-monitor')
  await expect(monitor).toBeVisible()
  await expect(page.getByTestId('spectrum')).toBeVisible()
  // 实时音高线：录音过程中就该出现，让人看见它听懂了什么
  await expect(page.getByTestId('pitch-line')).toBeVisible()
  const peak = Number(await monitor.getAttribute('data-peak'))
  console.log('录音中峰值电平：', peak, '（0 表示麦克风没进声音）')
  console.log('音高读数：', (await page.getByTestId('pitch-readout').textContent())?.trim())
  expect(peak).toBeGreaterThan(0.001)

  await page.waitForTimeout(1300)
  await page.getByRole('button', { name: '停止录音' }).click()

  // 先解码阶段的状态捞下来，断链就断在这里
  await page.waitForTimeout(600)
  console.log('停止后状态：', (await page.getByTestId('status').textContent())?.trim())

  // 原始录音要能回放，这是判断「录没录到」最快的一条路
  await expect(page.locator('audio')).toBeVisible()

  // 波形叠加音符：录完必须能看见「这个音对应哪一段波形」
  await expect(page.getByTestId('waveform-notes')).toBeVisible()

  // 录音路径会自动用钢琴回放，状态文案可能已经翻到「用钢琴弹出来」
  await expect(page.getByTestId('status')).toContainText(/识别出|用钢琴弹出来/, {
    timeout: 90_000,
  })

  const rows = page.getByTestId('note-row')
  const count = await rows.count()
  console.log(`识别出 ${count} 个音符`)
  console.log('页面日志：', logs.length === 0 ? '无' : logs.join(' | '))

  expect(count).toBeGreaterThan(0)
})
