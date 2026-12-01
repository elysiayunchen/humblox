import { expect, test } from '@playwright/test'

/**
 * 基准集录制页的端到端验证。
 *
 * 重点是「录了就丢」这个曾经真实发生过的事故：录完必须立刻落盘，
 * 刷新之后还在。所以这个测试里 reload 是关键的一步，不是凑数。
 */
test('基准页录一段、打分、存下来、刷新还在', async ({ page }) => {
  test.setTimeout(240_000)

  const logs: string[] = []
  page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`))

  await page.goto('/#/bench')
  await expect(page.getByTestId('bench-status')).toBeVisible()

  // 页面挂载时会预热模型，等它跑完再录，免得把初始化算进转换耗时
  await page.waitForTimeout(2000)

  await page.getByRole('button', { name: '开始录这一段' }).click()
  await page.waitForTimeout(2200)
  await page.getByRole('button', { name: /停止/ }).click()

  // 转换完会切到打分面板
  await expect(page.getByTestId('bench-review')).toBeVisible({ timeout: 90_000 })
  console.log('转换状态：', (await page.getByTestId('bench-status').textContent())?.trim())

  await page.getByTestId('score-4').click()
  await page.getByTestId('bench-save').click()
  await expect(page.getByTestId('bench-status')).toContainText('存好了')

  // 关键一步：刷新后数据必须还在
  await page.reload()
  await expect(page.getByText('已录 1 段')).toBeVisible()
  await expect(page.getByRole('cell', { name: '熟歌' })).toBeVisible()
  console.log('刷新后仍在：是')

  // 导出应该给出一个 JSON 文件
  const downloadPromise = page.waitForEvent('download')
  await page.getByTestId('bench-export').click()
  const download = await downloadPromise
  console.log('导出文件：', download.suggestedFilename())
  expect(download.suggestedFilename()).toMatch(/^humblox-bench-.*\.json$/)

  console.log('页面错误：', logs.length === 0 ? '无' : logs.join(' | '))
})
