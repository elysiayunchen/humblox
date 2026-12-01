import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../fixtures/synth/${name}`, import.meta.url))

/**
 * 钢琴音色端到端。
 *
 * M1 的核心承诺是「哼一段，听到钢琴版」。这条链路最容易断在两处：
 * 2.6 MB 的 soundfont 拉不下来，或者 99 个 ogg 采样解码失败。
 * 所以断言放在「点完试听之后页面说没说钢琴弹出来」。
 */
test('钢琴音色能加载并回放', async ({ page }) => {
  test.setTimeout(180_000)

  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (response) => {
    if (response.status() >= 400) {
      errors.push(`HTTP ${response.status()} ${response.url()}`)
    }
  })

  await page.goto('/#/debug')
  await expect(page.getByTestId('engine-state')).toHaveAttribute('data-state', 'ready', {
    timeout: 120_000,
  })

  await page.setInputFiles('input[type=file]', fixture('twinkle-22050.wav'))
  await expect(page.getByTestId('status')).toContainText('识别出')

  const startedAt = Date.now()
  await page.getByRole('button', { name: '试听结果' }).click()

  // 首次要拉 2.6 MB 并解码近百个采样，给足时间；缓存后应该很快
  await expect(page.getByTestId('status')).toContainText('用钢琴弹出来', { timeout: 120_000 })
  const firstLoadMs = Date.now() - startedAt
  console.log(`首次加载钢琴音色耗时：${firstLoadMs} ms`)
  console.log('状态：', (await page.getByTestId('status').textContent())?.trim())
  console.log('页面错误：', errors.length === 0 ? '无' : errors.join(' | '))

  expect(errors).toEqual([])
})
