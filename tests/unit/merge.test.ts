import { describe, expect, it } from 'vitest'
import { mergeAdjacentSamePitch, pruneWeakNotes } from '@core/merge'
import type { RawNote } from '@core/types'

function note(
  startSeconds: number,
  durSeconds: number,
  midi: number,
  amplitude = 0.5,
): RawNote {
  return { startSeconds, durSeconds, midi, amplitude }
}

describe('mergeAdjacentSamePitch', () => {
  it('把同一个音高的连续碎片合成一个音', () => {
    const merged = mergeAdjacentSamePitch([
      note(0, 0.05, 60),
      note(0.05, 0.06, 60),
      note(0.11, 0.09, 60),
    ])

    expect(merged).toHaveLength(1)
    expect(merged[0]?.startSeconds).toBe(0)
    expect(merged[0]?.durSeconds).toBeCloseTo(0.2, 6)
  })

  it('音高不同就分开，哪怕紧挨着', () => {
    const merged = mergeAdjacentSamePitch([note(0, 0.5, 60), note(0.5, 0.5, 62)])
    expect(merged).toHaveLength(2)
    expect(merged.map((item) => item.midi)).toEqual([60, 62])
  })

  it('空隙超过阈值就当作两个音', () => {
    const merged = mergeAdjacentSamePitch([note(0, 0.3, 60), note(0.6, 0.3, 60)])
    expect(merged).toHaveLength(2)
  })

  it('空隙正好在阈值内则合并', () => {
    const merged = mergeAdjacentSamePitch([note(0, 0.3, 60), note(0.35, 0.3, 60)], {
      maxGapSeconds: 0.06,
    })
    expect(merged).toHaveLength(1)
  })

  it('乱序输入会按起点排好再合并', () => {
    const merged = mergeAdjacentSamePitch([
      note(0.6, 0.3, 62),
      note(0.05, 0.25, 60),
      note(0, 0.05, 60),
    ])

    expect(merged.map((item) => item.midi)).toEqual([60, 62])
    expect(merged[0]?.startSeconds).toBe(0)
    expect(merged[0]?.durSeconds).toBeCloseTo(0.3, 6)
  })

  it('合并时取较大的力度', () => {
    const merged = mergeAdjacentSamePitch([note(0, 0.1, 60, 0.3), note(0.1, 0.1, 60, 0.8)])
    expect(merged[0]?.amplitude).toBe(0.8)
  })

  it('不改动入参', () => {
    const input = [note(0.1, 0.1, 60), note(0, 0.1, 60)]
    const snapshot = JSON.parse(JSON.stringify(input))
    mergeAdjacentSamePitch(input)
    expect(input).toEqual(snapshot)
  })

  it('空数组返回空数组', () => {
    expect(mergeAdjacentSamePitch([])).toEqual([])
  })
})

describe('pruneWeakNotes', () => {
  it('丢掉太短的音', () => {
    const kept = pruneWeakNotes([note(0, 0.01, 60), note(1, 0.2, 62)])
    expect(kept.map((item) => item.midi)).toEqual([62])
  })

  it('丢掉太弱的音', () => {
    const kept = pruneWeakNotes([note(0, 0.2, 60, 0.005), note(1, 0.2, 62, 0.5)])
    expect(kept.map((item) => item.midi)).toEqual([62])
  })
})
