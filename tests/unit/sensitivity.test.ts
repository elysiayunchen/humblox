import { describe, expect, it } from 'vitest'
import { FRAME_MS, sensitivityToParams } from '@core/sensitivity'

describe('sensitivityToParams', () => {
  it('默认 0.5 落在 M0 实测出的最优点上', () => {
    const params = sensitivityToParams(0.5)
    expect(params.onsetThreshold).toBeCloseTo(0.5, 3)
    expect(params.minNoteLengthFrames).toBe(7)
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
