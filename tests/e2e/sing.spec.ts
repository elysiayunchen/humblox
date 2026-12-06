import { expect, test, type Page } from '@playwright/test'

/**
 * 录音入口已经并进工作台。
 *
 * - 旧地址 #/sing 不再是一个单独的「哼唱台」，打开就是工作台
 * - 录音时只留一块频谱，不再有实时音高线
 * - 录完的波形和音符留在控制台下面，块同时出现在时间轴上
 */

async function recordOnce(page: Page, ms = 2200): Promise<void> {
  await page.getByTestId('studio-record').click()
  await page.waitForTimeout(ms)
  await page.getByTestId('studio-record').click()
  await expect(page.getByTestId('studio-take')).toBeVisible({ timeout: 120_000 })
}

test('旧地址 #/sing 打开就是工作台，录音结果直接留在控制台下面', async ({ page }) => {
  test.setTimeout(240_000)

  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))

  await page.goto('/#/sing')
  await expect(page.getByTestId('studio')).toBeVisible()
  // 不再有独立的「点一下，哼一段」大圆按钮
  await expect(page.getByTestId('sing-button')).toHaveCount(0)

  await page.getByTestId('studio-record').click()
  await expect(page.getByTestId('spectrum')).toBeVisible()
  // 录音部分简化：只留频谱，不再画实时音高线
  await expect(page.getByTestId('pitch-line')).toHaveCount(0)
  await page.waitForTimeout(2200)
  await page.getByTestId('studio-record').click()

  // 录完：控制台下面出现波形，时间轴上同时多一块
  await expect(page.getByTestId('studio-take')).toBeVisible({ timeout: 120_000 })
  await expect(page.getByTestId('waveform-notes')).toBeVisible()
  await expect(page.getByTestId('take-preview')).toBeVisible()
  await expect(page.getByTestId('clip-block')).toHaveCount(1)
  await expect(page.getByTestId('studio-message')).toContainText('已经成块')

  expect(errors).toEqual([])
})

test('每个块独立设音色：改一块不影响另一块，刷新后还在', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/')
  await recordOnce(page)
  await page.waitForTimeout(600)
  await recordOnce(page)
  await expect(page.getByTestId('clip-block')).toHaveCount(2)
  await expect(page.getByTestId('track-row')).toHaveCount(2)

  // 选中第一块，换成竖琴
  await page.getByTestId('clip-block').first().click()
  await expect(page.getByTestId('instrument-toggle')).toContainText('钢琴')
  await page.getByTestId('instrument-toggle').click()
  await page.getByTestId('instrument-orchestral_harp').click()
  await expect(page.getByTestId('track-row').first().locator('.tl-inst')).toHaveText('竖琴', {
    timeout: 90_000,
  })
  // 第二块还跟着原来的钢琴，不被连带改掉
  await expect(page.getByTestId('track-row').nth(1).locator('.tl-inst')).toHaveText('钢琴')

  // 刷新后两块各自的音色都得在
  await page.reload()
  await expect(page.getByTestId('track-row')).toHaveCount(2)
  await expect(page.getByTestId('track-row').first().locator('.tl-inst')).toHaveText('竖琴')
  await expect(page.getByTestId('track-row').nth(1).locator('.tl-inst')).toHaveText('钢琴')
})
