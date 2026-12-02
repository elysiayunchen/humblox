import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SENSITIVITY, FRAME_MS, sensitivityToParams } from '@core/sensitivity'

describe('sensitivityToParams', () => {
  it('0.5 是 M0 在 Vocadito 上 F1 最高的点：阈值 0.5、最短 7 帧', () => {
    const params = sensitivityToParams(0.5)
    expect(params.onsetThreshold).toBeCloseTo(0.5, 3)
    expect(params.minNoteLengthFrames).toBe(7)
  })

  it('默认灵敏度只有一个来源：DEFAULT_SENSITIVITY，取 0.6', () => {
    expect(DEFAULT_SENSITIVITY).toBe(0.6)
    // 0.6 对应 onset 0.476 / 最短 6 帧（约 70ms）
    expect(sensitivityToParams(DEFAULT_SENSITIVITY)).toMatchObject({
      onsetThreshold: 0.476,
      minNoteLengthFrames: 6,
    })
    expect(sensitivityToParams(Number.NaN).sensitivity).toBe(DEFAULT_SENSITIVITY)
  })

  it('两个页面的初始灵敏度都引用这个常量，不许再手写数字', () => {
    const uiDir = fileURLToPath(new URL('../../src/ui', import.meta.url))
    for (const file of ['SingPage.tsx', 'StudioPage.tsx']) {
      const source = readFileSync(join(uiDir, file), 'utf8')
      expect(source, `${file} 应引用 DEFAULT_SENSITIVITY`).toContain('DEFAULT_SENSITIVITY')
      // 回归：2026-12-01 两个页面各写了 useState(0.5)，界面实际停在 0.50，而注释和说明书是 0.6
      expect(source, `${file} 的灵敏度初始值不该是字面量`).not.toMatch(
        /setSensitivity\] = useState\(\d/,
      )
      expect(source, `${file} 的灵敏度 ref 初始值不该是字面量`).not.toMatch(
        /sensitivityRef = useRef\(\d/,
      )
    }
  })

  it('越松越容易检出：阈值降、最短长度减', () => {
    const strict = sensitivityToParams(0)
    const loose = sensitivityToParams(1)
    expect(loose.onsetThreshold).toBeLessThan(strict.onsetThreshold)
    expect(loose.minNoteLengthFrames).toBeLessThan(strict.minNoteLengthFrames)
  })

  it('两端值符合设计', () => {
    expect(sensitivityToParams(0)).toMatchObject({
      onsetThreshold: 0.62,
      minNoteLengthFrames: 11,
    })
    expect(sensitivityToParams(1)).toMatchObject({
      onsetThreshold: 0.38,
      minNoteLengthFrames: 3,
    })
  })

  it('超范围输入会被夹住，NaN 退回默认值', () => {
    expect(sensitivityToParams(-3).sensitivity).toBe(0)
    expect(sensitivityToParams(9).sensitivity).toBe(1)
    // 默认值从 0.5 调到 0.6：宁可多收一点，也别漏音
    expect(sensitivityToParams(Number.NaN).sensitivity).toBe(0.6)
  })

  it('单调：灵敏度升高时最短音符长度不上升', () => {
    let previous = sensitivityToParams(0).minNoteLengthFrames
    for (let value = 0.05; value <= 1.0001; value += 0.05) {
      const current = sensitivityToParams(value).minNoteLengthFrames
      expect(current).toBeLessThanOrEqual(previous)
      previous = current
    }
  })

  it('一帧约 11.6ms，11 帧约 128ms', () => {
    expect(FRAME_MS).toBeGreaterThan(11)
    expect(FRAME_MS).toBeLessThan(12)
    expect(FRAME_MS * 11).toBeGreaterThan(120)
    expect(FRAME_MS * 11).toBeLessThan(135)
  })
})
