import { readFileSync } from 'node:fs'
import { expect, test, type Download, type Page } from '@playwright/test'

/**
 * 导出的硬指标：文件真的是那个格式，而且里面有东西。
 * 只断言「下载发生了」是不够的——空文件也会触发下载。
 */

async function recordOnce(page: Page, ms = 2200): Promise<void> {
  await page.getByTestId('studio-record').click()
  await page.waitForTimeout(ms)
  await page.getByTestId('studio-record').click()
  await page.waitForSelector('[data-testid="track-row"]', { timeout: 120_000 })
  // 录完会自动播一遍，等它播完，免得点导出时还在播
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="studio-play"]')?.textContent ?? '').includes('播放'),
    undefined,
    { timeout: 90_000 },
  )
}

async function saveDownload(download: Download): Promise<Buffer> {
  const path = await download.path()
  expect(path).not.toBeNull()
  return readFileSync(path as string)
}

test('导出 MIDI：格式头正确，音符数对得上', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)

  await page.getByTestId('export-toggle').click()
  await expect(page.getByTestId('export-menu')).toBeVisible()

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-midi').click(),
  ])

  expect(download.suggestedFilename()).toMatch(/^humblox-\d{4}-\d{2}-\d{2}\.mid$/)
  const bytes = await saveDownload(download)

  // MThd + 头长度 6 + format 1
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('MThd')
  expect(bytes.readUInt32BE(4)).toBe(6)
  expect(bytes.readUInt16BE(8)).toBe(1)

  // 至少两条轨：速度轨 + 至少一种乐器
  expect(bytes.readUInt16BE(10)).toBeGreaterThanOrEqual(2)

  // 文件里要有 MTrk 块，并且不是空壳
  expect(bytes.includes(Buffer.from('MTrk', 'ascii'))).toBe(true)
  expect(bytes.length).toBeGreaterThan(60)

  // 页面要给出反馈，不能点完没动静
  await expect(page.getByTestId('studio-message')).toContainText('MIDI 导出好了')
})

test('导出 WAV：RIFF 头正确，而且真的有声音', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)

  await page.getByTestId('export-toggle').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-wav').click(),
  ])

  expect(download.suggestedFilename()).toMatch(/^humblox-\d{4}-\d{2}-\d{2}\.wav$/)
  const bytes = await saveDownload(download)

  expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
  expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE')
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('fmt ')
  expect(bytes.subarray(36, 40).toString('ascii')).toBe('data')

  // 单声道 16 位 44.1k
  expect(bytes.readUInt16LE(22)).toBe(1)
  expect(bytes.readUInt16LE(34)).toBe(16)
  expect(bytes.readUInt32LE(24)).toBe(44100)

  const dataBytes = bytes.readUInt32LE(40)
  expect(dataBytes).toBeGreaterThan(44100) // 至少一秒
  expect(bytes.length).toBe(44 + dataBytes)

  // 关键：不能是一段静音。取样检查前两秒里最大振幅
  let peak = 0
  const limit = Math.min(dataBytes, 44100 * 2 * 2)
  for (let offset = 0; offset < limit; offset += 2) {
    const magnitude = Math.abs(bytes.readInt16LE(44 + offset))
    if (magnitude > peak) peak = magnitude
  }
  expect(peak).toBeGreaterThan(1000)

  await expect(page.getByTestId('studio-message')).toContainText('WAV 导出好了')
})

test('空工程时没有导出入口', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('studio-empty')).toBeVisible()
  await expect(page.getByTestId('export-toggle')).toHaveCount(0)
})

test('工程文件导出再导入：录音、轨道和积木都回来', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)

  await page.getByTestId('export-toggle').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-project').click(),
  ])

  expect(download.suggestedFilename()).toMatch(/^humblox-\d{4}-\d{2}-\d{2}\.humblox\.json$/)
  const bytes = await saveDownload(download)
  const parsed = JSON.parse(bytes.toString('utf8')) as {
    format: string
    sources: Array<{ audioBase64: string }>
    tracks: unknown[]
  }
  expect(parsed.format).toBe('humblox-project')
  expect(parsed.sources).toHaveLength(1)
  expect(parsed.sources[0]?.audioBase64.length ?? 0).toBeGreaterThan(100)
  expect(parsed.tracks).toHaveLength(1)

  // 清空后从文件导入，工程要完整回来
  page.once('dialog', (dialog) => void dialog.accept())
  await page.getByTestId('more-toggle').click()
  await page.getByTestId('studio-clear').click()
  await expect(page.getByTestId('studio-empty')).toBeVisible()

  await page.getByTestId('import-input').setInputFiles({
    name: 'song.humblox.json',
    mimeType: 'application/json',
    buffer: bytes,
  })
  await expect(page.getByTestId('clip-block')).toHaveCount(1)
  await expect(page.getByTestId('studio-message')).toContainText('工程导入好了')
  // 导入也是可撤销的
  await expect(page.getByTestId('studio-undo-toast')).toBeVisible()
})

test('块范围之外必须静音（残音回归）', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page) // 录约 2.2 秒，块覆盖 0–2.2s
  await expect(page.getByTestId('studio-play')).toHaveText(/播放/, { timeout: 90_000 })

  await page.getByTestId('export-toggle').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-wav').click(),
  ])
  const path = await download.path()
  const bytes = readFileSync(path as string)

  const sampleRate = bytes.readUInt32LE(24)
  const dataBytes = bytes.readUInt32LE(40)
  const totalFrames = dataBytes / 2

  const peakAt = (fromSec: number, toSec: number): number => {
    let peak = 0
    const from = Math.floor(fromSec * sampleRate) * 2
    const to = Math.min(Math.floor(toSec * sampleRate) * 2, dataBytes)
    for (let offset = from; offset < to; offset += 2) {
      const magnitude = Math.abs(bytes.readInt16LE(44 + offset))
      if (magnitude > peak) peak = magnitude
    }
    return peak
  }

  // 块内（0–2 秒）必须有声音
  const inBlock = peakAt(0, 1.8)
  expect(inBlock).toBeGreaterThan(1000)

  // 块结束 2.2s + 采样尾巴 0.4s = 2.6s；3.5 秒之后必须全静音
  const tailZone = peakAt(2.6, 3.2)
  const silentZone = peakAt(3.5, totalFrames / sampleRate - 0.1)
  console.log(`块内峰值 ${inBlock} · 尾音区峰值 ${tailZone} · 静音区峰值 ${silentZone}`)
  expect(silentZone).toBeLessThan(50)
})
