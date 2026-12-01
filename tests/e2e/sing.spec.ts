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

  await page.goto('/#/sing')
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
 * 换音色：点一下就用新音色重放，选择要记进工程、刷新后还在。
 * 竖琴那份要现下 2 MB，所以超时给得宽。
 */
test('换音色：点一下换掉，刷新后还记得', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/#/sing')
  await page.getByTestId('sing-button').click()
  await page.waitForTimeout(2200)
  await page.getByTestId('sing-button').click()
  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 120_000 })

  // 十二种音色都要在界面上
  const cards = page.locator('.instrument-card')
  expect(await cards.count()).toBe(12)

  await expect(page.getByTestId('instrument-acoustic_grand_piano')).toHaveClass(/active/)

  await page.getByTestId('instrument-orchestral_harp').click()
  await expect(page.getByTestId('instrument-orchestral_harp')).toHaveClass(/active/)
  await expect(page.getByTestId('sing-status')).toContainText('竖琴', { timeout: 90_000 })
  console.log('已切到竖琴：', (await page.getByTestId('sing-status').textContent())?.trim())

  // 刷新后选择要留住
  await page.reload()
  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('instrument-orchestral_harp')).toHaveClass(/active/)
  console.log('刷新后仍是竖琴')
})

/**
 * 灵敏度滑杆：拖一下就该用新参数重转，但**不能**在工程里多出一段。
 * 重转复用同一个 clip id，这条断言就是守住那个复用逻辑。
 */
test('灵敏度滑杆：拖动后重新转谱，工程段数不增加', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/#/sing')
  await page.getByTestId('sing-button').click()
  await page.waitForTimeout(2200)
  await page.getByTestId('sing-button').click()
  await expect(page.getByTestId('sing-result')).toBeVisible({ timeout: 120_000 })

  const before = (await page.getByTestId('sing-sensitivity-value').textContent())?.trim()
  await expect(page.getByTestId('sing-project-count')).toContainText('1 段')

  // React 监听的是 input 事件，直接改 value 不会触发（它有自己的 value tracker），
  // 必须走原生 setter 再手动派发。
  await page.getByTestId('sing-sensitivity').evaluate((node) => {
    const input = node as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, '1')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

  await expect(page.getByTestId('sing-sensitivity-value')).toHaveText('1.00')
  console.log(`灵敏度：${before} → 1.00`)

  // 等防抖 + 重转跑完
  await page.waitForTimeout(4000)
  await expect(page.getByTestId('sing-result')).toBeVisible()
  await expect(page.getByTestId('sing-project-count')).toContainText('1 段')
  console.log('重转完成：工程仍是 1 段（没有因为拖滑杆多出片段）')
})
test('工程文件：录完刷新，内容还在', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/#/sing')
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
