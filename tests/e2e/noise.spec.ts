import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

/**
 * 吵闹环境下的确定性音频测试（PLAN 6.8 的补充）。
 *
 * 夹具是《小星星》第一句叠了三层噪声：宽带嘶声、55 Hz 低频轰鸣、
 * 以及一直响的 220 Hz 纯音（A3）。这条用例要证的是两件事：
 *
 * 1. 底噪治理没把旋律弄坏——C C G G A A G 仍然认成 C G A G；
 * 2. 那个 220 Hz 的固定音没有被当成音符——存下来的结果里不该出现 A3。
 *
 * 换言之：环境吵的时候，「多出来的音」要消失，「本来有的音」要留着。
 */
const fixture = fileURLToPath(
  new URL('../fixtures/synth/twinkle-noisy-22050.wav', import.meta.url),
)

test.use({
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  },
})

interface StoredNote {
  midi: number
  start: number
  dur: number
}

interface StoredSource {
  notes: StoredNote[]
  sensitivity: number | undefined
}

function readFirstSource(page: Page): Promise<StoredSource | null> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('humblox')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const get = db.transaction('project', 'readonly').objectStore('project').get('current')
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            const file = get.result as
              | {
                  sources?: Array<{
                    sensitivity?: number
                    notes: Array<{ midi: number; startSeconds: number; durSeconds: number }>
                  }>
                }
              | undefined
            db.close()
            const source = file?.sources?.[0]
            if (source === undefined) {
              resolve(null)
              return
            }
            resolve({
              notes: source.notes.map((note) => ({
                midi: note.midi,
                start: note.startSeconds,
                dur: note.durSeconds,
              })),
              sensitivity: source.sensitivity,
            })
          }
        }
      }),
  )
}

test('环境有底噪时，旋律还在，噪声不出音', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/')
  await expect(page.getByTestId('studio-sensitivity')).toHaveValue('0.6')

  await page.getByTestId('studio-record').click()
  await page.waitForTimeout(6000)
  await page.getByTestId('studio-record').click()

  await page.waitForSelector('[data-testid="track-row"]', { timeout: 120_000 })
  const source = await readFirstSource(page)
  expect(source).not.toBeNull()
  const notes = source?.notes ?? []

  // 噪声不该被认成音符：220 Hz 的固定音是 A3
  const noiseNotes = notes.filter((note) => note.midi === 57)
  expect(noiseNotes.length, '220 Hz 底噪被当成了 A3').toBe(0)

  // 旋律还得在：C G A G
  const expected = [
    { midi: 60, start: 0 },
    { midi: 67, start: 1.2 },
    { midi: 69, start: 2.4 },
    { midi: 67, start: 3.6 },
  ]
  expect(notes.length).toBeGreaterThanOrEqual(4)
  for (const [index, want] of expected.entries()) {
    const got = notes[index]
    expect(got, `第 ${index + 1} 个音`).toBeDefined()
    expect(Math.round(got?.midi ?? -1), `第 ${index + 1} 个音的音高`).toBe(want.midi)
    expect(
      Math.abs((got?.start ?? -99) - want.start),
      `第 ${index + 1} 个音的起点`,
    ).toBeLessThan(0.12)
  }

  // 整体上不该冒出旋律以外的短音
  const melodyPitches = new Set([60, 67, 69])
  const strays = notes.filter((note) => !melodyPitches.has(Math.round(note.midi)))
  expect(strays.length, `多出来的音：${strays.map((note) => note.midi).join(',')}`).toBeLessThanOrEqual(1)
})
