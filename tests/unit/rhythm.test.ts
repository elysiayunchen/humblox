import { describe, expect, it } from 'vitest'
import type { RawNote } from '@core/types'
import {
  analyzeRhythm,
  barAlignedDuration,
  barSeconds,
  barsForDuration,
  beatTimesInRange,
  extractOnsets,
  gridSeconds,
  quantizeNotes,
  snapToBarSec,
  snapToBeatSec,
  snapUpToBarSec,
  type TempoTrack,
} from '@core/rhythm'

function note(startSeconds: number, durSeconds: number, midi = 60, amplitude = 0.8): RawNote {
  return { startSeconds, durSeconds, midi, amplitude }
}

/** 按给定的起点列表和间隔铺一段旋律 */
function sequence(count: number, intervalSec: number, durSeconds = 0.3, jitter?: (i: number) => number): RawNote[] {
  return Array.from({ length: count }, (_, i) => {
    const offset = jitter ? jitter(i) : 0
    return note(i * intervalSec + offset, durSeconds, 60 + ((i * 2) % 12))
  })
}

const RHYTHM_120: TempoTrack = { bpm: 120, beatSeconds: 0.5, originSec: 0, confidence: 1 }

describe('节拍分析：找速度与拍点', () => {
  it('120 BPM 的均匀旋律认成 120，不会认成一半的 60', () => {
    const result = analyzeRhythm(sequence(16, 0.5, 0.4))
    expect(result.bpm).toBeGreaterThan(118)
    expect(result.bpm).toBeLessThan(122)
    expect(result.confidence).toBeGreaterThan(0.8)
    const nearOrigin = Math.min(result.originSec, result.beatSeconds - result.originSec)
    expect(nearOrigin).toBeLessThan(0.05)
  })

  it('80 BPM 慢速旋律认成 80 左右', () => {
    const result = analyzeRhythm(sequence(12, 0.75, 0.6))
    expect(result.bpm).toBeGreaterThan(78.5)
    expect(result.bpm).toBeLessThan(81.5)
    expect(result.confidence).toBeGreaterThan(0.8)
  })

  it('140 BPM 快歌认成 140 左右', () => {
    const result = analyzeRhythm(sequence(20, 60 / 140, 0.25))
    expect(result.bpm).toBeGreaterThan(138.5)
    expect(result.bpm).toBeLessThan(141.5)
  })

  it('整段没从 0 秒开口时，拍点原点跟着第一声走，不硬贴 0', () => {
    const shifted = sequence(10, 0.5, 0.4).map(n => ({ ...n, startSeconds: n.startSeconds + 0.37 }))
    const result = analyzeRhythm(shifted)
    expect(result.bpm).toBeGreaterThan(118)
    expect(result.bpm).toBeLessThan(122)
    // 拍点原点与 0.37 同余（模一拍）
    const diff = Math.abs(result.originSec - 0.37)
    const wrapped = Math.min(diff, Math.abs(diff - result.beatSeconds))
    expect(wrapped).toBeLessThan(0.05)
  })

  it('人手 ±0.02s 抖动仍能认出 100 BPM，把握度下降但还在', () => {
    const jittered = sequence(14, 0.6, 0.45, i => ((i % 3) - 1) * 0.02)
    const result = analyzeRhythm(jittered)
    expect(result.bpm).toBeGreaterThan(98)
    expect(result.bpm).toBeLessThan(102)
    expect(result.confidence).toBeGreaterThan(0.5)
  })

  it('音符少于 3 个时不给速度，把握度为 0', () => {
    const result = analyzeRhythm([note(0.3, 0.4), note(0.9, 0.4)])
    expect(result.confidence).toBe(0)
    expect(result.bpm).toBe(120)
    expect(result.originSec).toBeGreaterThanOrEqual(0)
    expect(result.originSec).toBeLessThan(result.beatSeconds)
  })

  it('空输入返回占位结果，不抛错', () => {
    const result = analyzeRhythm([])
    expect(result.confidence).toBe(0)
    expect(result.beatSeconds).toBe(0.5)
  })

  it('可指定速度搜索范围：限制在 90–150 时，60 BPM 的缓慢旋律会被认到范围内的两倍速', () => {
    const slow = sequence(8, 1.0, 0.6)
    const result = analyzeRhythm(slow, { minBpm: 90, maxBpm: 150 })
    expect(result.bpm).toBeGreaterThanOrEqual(90)
    expect(result.bpm).toBeLessThanOrEqual(150)
  })

  it('同一下手抖出来的两个起音（间隔 < 0.05s）合并成一个', () => {
    const merged = extractOnsets([note(0.0, 0.5), note(0.02, 0.2), note(0.5, 0.5)])
    expect(merged).toHaveLength(2)
    expect(merged[0]?.t).toBe(0)
  })
})

describe('量化：「整齐与自然」滑杆', () => {
  it('strength = 0 原样复制，不吸附也不改原数组', () => {
    const notes = [note(0.02, 0.3), note(0.47, 0.3)]
    const result = quantizeNotes(notes, RHYTHM_120, 0)
    expect(result).toEqual(notes)
    expect(result).not.toBe(notes)
    expect(result[0]).not.toBe(notes[0])
  })

  it('strength = 1 时起点和终点都落到八分网格上（120 BPM，网格 0.25s）', () => {
    const notes = [note(0.02, 0.3), note(0.47, 0.3), note(0.98, 0.3)]
    const result = quantizeNotes(notes, RHYTHM_120, 1)
    expect(result.map(n => n.startSeconds)).toEqual([0, 0.5, 1])
    expect(result.map(n => n.durSeconds)).toEqual([0.25, 0.25, 0.25])
  })

  it('比一条网格线还短的音，量化后至少保留一条网格线的时值', () => {
    const result = quantizeNotes([note(0.02, 0.05)], RHYTHM_120, 1)
    expect(result[0]?.startSeconds).toBe(0)
    expect(result[0]?.durSeconds).toBe(0.25)
  })

  it('strength = 0.5 往网格拉一半，介于原样和整齐之间', () => {
    const result = quantizeNotes([note(0.02, 0.3)], RHYTHM_120, 1)
    const half = quantizeNotes([note(0.02, 0.3)], RHYTHM_120, 0.5)
    expect(half[0]?.startSeconds).toBeCloseTo(0.01, 6)
    // 终点 .32 被拉向 .25 一半到 .285，起点 .02 被拉向 0 一半到 .01，时值 .275
    expect(half[0]?.durSeconds).toBeCloseTo(0.275, 6)
    expect(result[0]?.durSeconds).toBeCloseTo(0.25, 6)
  })

  it('拍点原点不在 0 时，网格跟着原点走', () => {
    const rhythm: TempoTrack = { bpm: 120, beatSeconds: 0.5, originSec: 0.1, confidence: 1 }
    const result = quantizeNotes([note(0.33, 0.25)], rhythm, 1)
    expect(result[0]?.startSeconds).toBeCloseTo(0.35, 6)
  })

  it('细网格（每拍四份）能把十六分的提前量吸到位', () => {
    const result = quantizeNotes([note(0.13, 0.3)], RHYTHM_120, 1, { subdivision: 4 })
    expect(result[0]?.startSeconds).toBeCloseTo(0.125, 6)
    expect(gridSeconds(RHYTHM_120, 4)).toBeCloseTo(0.125, 6)
  })
})

describe('整小节对齐：拖动、接续与时长补齐', () => {
  it('120 BPM 下一小节 2 秒', () => {
    expect(barSeconds(RHYTHM_120)).toBeCloseTo(2, 6)
  })

  it('时长补齐到整小节：不足补满，正好不追加', () => {
    expect(barsForDuration(0, RHYTHM_120)).toBe(0)
    expect(barsForDuration(0.1, RHYTHM_120)).toBe(1)
    expect(barsForDuration(2, RHYTHM_120)).toBe(1)
    expect(barsForDuration(2.01, RHYTHM_120)).toBe(2)
    expect(barAlignedDuration(3.2, RHYTHM_120)).toBe(4)
  })

  it('拖动吸附到最近的整小节线，接续向上吸', () => {
    expect(snapToBarSec(3.1, RHYTHM_120)).toBe(4)
    expect(snapToBarSec(2.9, RHYTHM_120)).toBe(2)
    expect(snapUpToBarSec(2, RHYTHM_120)).toBe(2)
    expect(snapUpToBarSec(2.01, RHYTHM_120)).toBe(4)
  })

  it('拍点吸附与拍点列表', () => {
    expect(snapToBeatSec(0.74, RHYTHM_120)).toBe(0.5)
    const shifted: TempoTrack = { ...RHYTHM_120, originSec: 0.1 }
    expect(snapToBeatSec(0.33, shifted)).toBeCloseTo(0.1, 6)
    expect(beatTimesInRange(RHYTHM_120, 0.5, 2)).toEqual([0.5, 1, 1.5, 2])
    expect(beatTimesInRange(RHYTHM_120, 2, 1)).toEqual([])
  })
})