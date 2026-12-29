import { describe, expect, it } from 'vitest'
import { fillPitchGaps } from '@core/pitchGapFill'
import type { RawNote } from '@core/types'

function note(startSeconds: number, durSeconds: number, midi: number): RawNote {
  return { startSeconds, durSeconds, midi, amplitude: 0.7 }
}

describe('稳定基频补空档', () => {
  it('截掉与已有音重叠的边缘，只补足够长的空档', () => {
    const existing = [note(10.32, 0.15, 58), note(14.63, 0.34, 68)]
    const candidates = [note(10.08, 0.38, 58), note(14.33, 0.32, 69)]

    const result = fillPitchGaps(existing, candidates)

    expect(result.map(({ startSeconds, midi }) => ({ startSeconds, midi }))).toEqual([
      { startSeconds: 10.08, midi: 58 },
      { startSeconds: 10.32, midi: 58 },
      { startSeconds: 14.33, midi: 69 },
      { startSeconds: 14.63, midi: 68 },
    ])
    expect(result[0]?.durSeconds).toBeCloseTo(0.21, 5)
    expect(result[2]?.durSeconds).toBeCloseTo(0.27, 5)
  })

  it('短边界碎片和已覆盖的音不重复加入', () => {
    const existing = [note(4, 0.3, 60)]
    const candidates = [note(3.8, 0.25, 60), note(5, 0.12, 64)]

    expect(fillPitchGaps(existing, candidates)).toEqual(existing)
  })

  it('保留未被模型覆盖的独立候选音', () => {
    const candidate = note(2, 0.24, 69)
    const [result] = fillPitchGaps([], [candidate])

    expect(result).toMatchObject({ startSeconds: 2, midi: 69, amplitude: 0.7 })
    expect(result?.durSeconds).toBeCloseTo(0.24, 5)
  })
})
