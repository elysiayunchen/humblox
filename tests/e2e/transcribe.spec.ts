import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../fixtures/synth/${name}`, import.meta.url))

interface DetectedNote {
  midi: number
  start: number
}

interface RunResult {
  contour: number[]
  noteCount: number
  rawCount: number
  audioMs: number
  inferenceMs: number
  backend: string
  modelLoadMs: number
}

async function readNotes(page: Page): Promise<DetectedNote[]> {
  const rows = page.getByTestId('note-row')
  const count = await rows.count()
  const notes: DetectedNote[] = []
  for (let i = 0; i < count; i += 1) {
    const row = rows.nth(i)
    notes.push({
      midi: Number(await row.getAttribute('data-midi')),
      start: Number(await row.getAttribute('data-start')),
    })
  }
  return notes
}

async function readRun(page: Page): Promise<RunResult> {
  const notes = await readNotes(page)
  const metrics = page.getByTestId('metrics')
  const contour: number[] = []
  for (const note of notes) {
    if (contour[contour.length - 1] !== note.midi) {
      contour.push(note.midi)
    }
  }
  return {
    contour,
    noteCount: notes.length,
    rawCount: Number(await metrics.getAttribute('data-raw-count')),
    audioMs: Number(await metrics.getAttribute('data-audio-ms')),
    inferenceMs: Number(await metrics.getAttribute('data-inference-ms')),
    backend: String(await metrics.getAttribute('data-backend')),
    modelLoadMs: Number(await metrics.getAttribute('data-model-load-ms')),
  }
}

/**
 * 打开调试台并等预热完成，保证测到的是稳态性能而不是初始化开销。
 *
 * 循环里必须 reload 而不是重复 goto 同一个 URL——Chrome 会把只有 hash 相同的
 * 导航当成同文档跳转，页面不重载，上一次的结果还挂在那儿，断言就会读到残留状态。
 */
async function openReady(page: Page): Promise<void> {
  if (page.url().includes('#/debug')) {
    await page.reload()
  } else {
    await page.goto('/#/debug')
  }
  await expect(page.getByTestId('engine-state')).toHaveAttribute('data-state', 'ready', {
    timeout: 120_000,
  })
}

test('四段合成音的旋律轮廓与原始旋律一致', async ({ page }) => {
  test.setTimeout(300_000)

  const expected: Record<string, number[]> = {
    // 小星星第一句 C C G G A A G，前两对同音被合并
    'twinkle-22050.wav': [60, 67, 69, 67],
    // 同一段旋律换个采样率，验证重采样路径
    'twinkle-44100.wav': [60, 67, 69, 67],
    // C4 E4 G4 C5 再下来，考八度
    'arpeggio-22050.wav': [60, 64, 67, 72, 67, 64],
    // 切分节奏
    'syncopation-22050.wav': [62, 65, 69, 67, 65, 62],
  }

  const observed: Record<string, RunResult> = {}

  for (const [name, wanted] of Object.entries(expected)) {
    await openReady(page)
    await page.setInputFiles('input[type=file]', fixture(name))
    await expect(page.getByTestId('status')).toContainText('识别出', { timeout: 120_000 })

    const run = await readRun(page)
    observed[name] = run
    expect(run.contour, `${name} 的旋律轮廓`).toEqual(wanted)
  }

  console.log('M0 实测：', JSON.stringify(observed, null, 2))
})

test('预热后推理速度达到 M0 门槛：10 秒音频不超过 3 秒', async ({ page }) => {
  test.setTimeout(300_000)

  await openReady(page)
  await page.setInputFiles('input[type=file]', fixture('twinkle-22050.wav'))
  await expect(page.getByTestId('status')).toContainText('识别出', { timeout: 120_000 })

  const run = await readRun(page)
  const perTenSeconds = (run.inferenceMs / run.audioMs) * 10_000

  console.log(
    `音频 ${(run.audioMs / 1000).toFixed(2)}s · 推理 ${(run.inferenceMs / 1000).toFixed(2)}s · ` +
      `折算 10s 音频需 ${(perTenSeconds / 1000).toFixed(2)}s · 后端 ${run.backend} · ` +
      `模型加载 ${run.modelLoadMs.toFixed(0)}ms`,
  )

  expect(run.backend).not.toBe('unknown')
  expect(perTenSeconds).toBeLessThan(3_000)
})
