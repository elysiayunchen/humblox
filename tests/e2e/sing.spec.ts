import { expect, test } from '@playwright/test'

/**
 * 哼唱台（产品门面）的端到端。
 *
 * 验的是 P4 和 P6 两条设计原则：
 * - P4 三步魔法：不看说明，点一下、哼、听到钢琴版
 * - P6 渐进复杂度：首屏同时可见的按钮不超过 5 个
 */
test('首屏干净、点一下能哼、哼完听到钢琴、能再来一段', async ({ page }) => {
  test.setTimeout(240_000)

  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))

  await page.goto('/')
  await expect(page.getByTestId('sing-button')).toBeVisible()

  // P6：首屏按钮不超过 5 个
  const buttonCount = await page.locator('button').count()
  console.log('首屏按钮数：', buttonCount)
  expect(buttonCount).toBeLessThanOrEqual(5)

  // P3：界面上不该出现乐理名词
  const bodyText = (await page.locator('body').innerText()) ?? ''
  for (const word of ['调性', '音阶', '和弦', 'BPM', '小节', '量化']) {
    expect(bodyText.includes(word), `界面上出现了乐理名词「${word}」`).toBe(false)
  }

  await page.getByTestId('sing-button').click()
  await page.waitForTimeout(2200)

  // 录音中音高线应该出现
  await expect(page.getByTestId('pitch-line')).toBeVisible()
  console.log('录音中：音高线已出现')

  await page.getByTestId('sing-button').click()

  // 录完自动转谱 + 自动钢琴回放
  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByTestId('waveform-notes')).toBeVisible()
  await expect(page.getByTestId('sing-replay')).toBeVisible()
  await expect(page.getByTestId('sing-again')).toBeVisible()
  console.log('结果面板：波形与两个按钮都在')

  await page.getByTestId('sing-replay').click()

  await page.getByTestId('sing-again').click()
  await expect(page.getByTestId('sing-button')).toBeVisible()
  await expect(page.getByTestId('sing-result')).toHaveCount(0)
  console.log('再哼一段：已回到首屏')

  console.log('页面错误：', errors.length === 0 ? '无' : errors.join(' | '))
  expect(errors).toEqual([])
})

test('调试台仍在 #/debug 可访问', async ({ page }) => {
  await page.goto('/#/debug')
  await expect(page.getByTestId('mic-env')).toBeVisible()
  await expect(page.getByTestId('engine-state')).toBeVisible()
})

/**
 * 工程文件 v1 的硬指标：关页不丢。
 * 这里用 reload 模拟，因为 reload 等于重新打开同一份 IndexedDB。
 */
test('工程文件：录完刷新，内容还在', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/')
  await expect(page.getByTestId('sing-button')).toBeVisible()

  await page.getByTestId('sing-button').click()
  await page.waitForTimeout(2200)
  await page.getByTestId('sing-button').click()

  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 120_000 })

  // 存完工程计数应该出现
  await expect(page.getByTestId('sing-project-count')).toContainText('1 段')
  console.log('录完：工程计数 =', (await page.getByTestId('sing-project-count').textContent())?.trim())

  // 刷新 = 关页重开
  await page.reload()

  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('sing-project-count')).toContainText('1 段')
  await expect(page.getByTestId('waveform-notes')).toBeVisible()
  await expect(page.getByTestId('sing-replay')).toBeVisible()
  console.log('刷新后：结果、波形、工程计数都还在')
})
