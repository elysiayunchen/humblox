import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

/**
 * 确定性音频测试（PLAN 6.8）。
 *
 * 让假麦克风循环播放一段音高完全已知的旋律，走完
 * 「麦克风 → 录音 → 解码 → 重采样 → 转谱 → 写库」整条链路，
 * 再直接读工程库，断言存下来的音符和原旋律一致。
 *
 * 其他 e2e 用的是 Chrome 假设备的固定蜂鸣，只能证明「链路通了」；
 * 这一条证明的是「转得对不对」，所以转谱相关的一切改动都要过它。
 *
 * 夹具是小星星第一句 C C G G A A G，100 BPM，每拍 0.6 秒。
 * 同音相邻的两个会被合并成一个长音，所以期望轮廓是 C G A G。
 */
const fixture = fileURLToPath(new URL('../fixtures/synth/twinkle-44100.wav', import.meta.url))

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

/** 直接读工程库里的录音池：断言的是真正存下来的音符，不是界面上的字。 */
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

test('假麦克风喂一段小星星，存下来的音符和原旋律一致', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto('/')
  await expect(page.getByTestId('studio-sensitivity')).toHaveValue('0.6')

  // 夹具 5.2 秒、循环播放；多录的零点几秒是下一遍的开头，不影响下面的断言
  await page.getByTestId('studio-record').click()
  await page.waitForTimeout(5400)
  await page.getByTestId('studio-record').click()

  await page.waitForSelector('[data-testid="track-row"]', { timeout: 120_000 })
  const source = await readFirstSource(page)
  expect(source).not.toBeNull()
  const notes = source?.notes ?? []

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
    ).toBeLessThan(0.1)
  }

  // 同音相邻被合并：前三个音各占两拍，约 1.2 秒
  for (const got of notes.slice(0, 3)) {
    expect(got.dur).toBeGreaterThan(1.0)
    expect(got.dur).toBeLessThan(1.4)
  }

  // 转谱用的就是界面上的默认灵敏度
  expect(source?.sensitivity).toBe(0.6)
})
