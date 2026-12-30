import { describe, expect, it } from 'vitest'
import type { RawNote } from '@core/types'
import {
  analyzeSource,
  DEFAULT_GROOVE,
  fitSourceNotes,
  GROOVE_MAX,
  GROOVE_MIN,
  keyModeLabel,
  rhythmForAnalysis,
  toggleKeyMode,
} from '@core/fit'
import { countOutOfKey, type MusicalKey } from '@core/theory'

const C_MAJOR: MusicalKey = { tonic: 'C', mode: 'major' }

/**
 * 一段 120 BPM、C 大调的小旋律：每拍起音，节奏有长有短（避免全等长被认成半速）。
 * 起点按每拍 0.5 秒排。
 */
function melodyC(): RawNote[] {
  const pitches = [60, 62, 64, 65, 67, 69, 71, 72]
  const durs = [0.5, 0.5, 0.25, 0.25, 0.5, 0.5, 0.5, 0.5]
  const starts = [0, 0.5, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0]
  return pitches.map((midi, index) => ({
    startSeconds: starts[index] ?? 0,
    durSeconds: durs[index] ?? 0.5,
    midi,
    amplitude: 0.8,
  }))
}

describe('analyzeSource：给一段录音做调性与速度体检', () => {
  it('C 大调的拍点旋律：认得是 C 大调、约 120 BPM，而且有把握', () => {
    const analysis = analyzeSource(melodyC())

    expect(analysis.key).toEqual({ tonic: 'C', mode: 'major' })
    expect(analysis.keyConfidence).toBeGreaterThan(0.5)
    expect(analysis.alternative).toBeUndefined()
    expect(analysis.bpm).toBeGreaterThan(118)
    expect(analysis.bpm).toBeLessThan(122)
    expect(analysis.beatConfidence).toBeGreaterThan(0.3)
    expect(Number.isFinite(analysis.originSec)).toBe(true)
  })

  it('空输入：不乱崩也不瞎猜，把握全是 0，速度给个保底值', () => {
    const analysis = analyzeSource([])

    expect(analysis.keyConfidence).toBe(0)
    expect(analysis.beatConfidence).toBe(0)
    expect(analysis.bpm).toBe(120)
    expect(analysis.originSec).toBe(0)
  })

  it('只有一个音：调性拿不准时给出另一个候选，让用户二选一听', () => {
    const analysis = analyzeSource([
      { startSeconds: 0, durSeconds: 1, midi: 64, amplitude: 0.8 },
    ])

    expect(analysis.keyConfidence).toBeLessThan(0.5)
    expect(analysis.alternative).toBeDefined()
    if (analysis.alternative !== undefined) {
      expect(analysis.alternative.mode === 'major' || analysis.alternative.mode === 'minor').toBe(
        true,
      )
    }
  })
})

describe('rhythmForAnalysis：把分析结果拼成节拍，速度会被夹在合理范围', () => {
  it('原速直接用，拍长 = 60 / 速度，原点与把握带过来', () => {
    const analysis = analyzeSource(melodyC())
    const rhythm = rhythmForAnalysis(analysis)

    expect(rhythm.bpm).toBe(analysis.bpm)
    expect(rhythm.beatSeconds).toBeCloseTo(60 / analysis.bpm, 10)
    expect(rhythm.originSec).toBe(analysis.originSec)
    expect(rhythm.confidence).toBe(analysis.beatConfidence)
  })

  it('人工改速度时夹在 40–200 之间，坏值退回下限也不抛错', () => {
    const analysis = analyzeSource(melodyC())

    expect(rhythmForAnalysis(analysis, 20).bpm).toBe(40)
    expect(rhythmForAnalysis(analysis, 400).bpm).toBe(200)
    expect(rhythmForAnalysis(analysis, Number.NaN).bpm).toBe(40)
  })
})

describe('fitSourceNotes：贴调 + 按「整齐 / 自然」重排节奏', () => {
  it('默认滑杆在「自然」：只动音高，起止点和响度原样保留', () => {
    expect(DEFAULT_GROOVE).toBe(GROOVE_MIN)
    const raw = melodyC()
    const analysis = analyzeSource(raw)
    const fitted = fitSourceNotes(raw, analysis, C_MAJOR, DEFAULT_GROOVE)

    expect(fitted).toHaveLength(raw.length)
    fitted.forEach((note, index) => {
      expect(note.startSeconds).toBe(raw[index]?.startSeconds)
      expect(note.durSeconds).toBe(raw[index]?.durSeconds)
      expect(note.amplitude).toBe(raw[index]?.amplitude)
    })
  })

  it('把 G 大调（带 F#）的旋律贴进 C 大调：音域不跨八度乱跑，调外音归零', () => {
    const gMajorMelody: RawNote[] = [
      { startSeconds: 0, durSeconds: 0.5, midi: 67, amplitude: 0.8 },
      { startSeconds: 0.5, durSeconds: 0.5, midi: 69, amplitude: 0.8 },
      { startSeconds: 1.0, durSeconds: 0.5, midi: 71, amplitude: 0.8 },
      { startSeconds: 1.5, durSeconds: 0.5, midi: 73, amplitude: 0.8 },
      { startSeconds: 2.0, durSeconds: 0.5, midi: 74, amplitude: 0.8 },
      { startSeconds: 2.5, durSeconds: 0.5, midi: 76, amplitude: 0.8 },
      { startSeconds: 3.0, durSeconds: 0.5, midi: 78, amplitude: 0.8 },
      { startSeconds: 3.5, durSeconds: 0.5, midi: 79, amplitude: 0.8 },
    ]
    const analysis = analyzeSource(gMajorMelody)
    const fitted = fitSourceNotes(gMajorMelody, analysis, C_MAJOR, DEFAULT_GROOVE)

    expect(fitted).toHaveLength(gMajorMelody.length)
    expect(countOutOfKey(fitted, C_MAJOR)).toBe(0)
    const lowest = Math.min(...fitted.map((note) => note.midi))
    expect(lowest).toBeGreaterThanOrEqual(60)
  })

  it('滑杆拉到最「整齐」：起点和时长都落到八分网格（+ 原点）上，最少一格', () => {
    const raw: RawNote[] = [
      { startSeconds: 0.03, durSeconds: 0.46, midi: 60, amplitude: 0.8 },
      { startSeconds: 0.52, durSeconds: 0.21, midi: 64, amplitude: 0.8 },
      { startSeconds: 1.04, durSeconds: 0.47, midi: 67, amplitude: 0.8 },
      { startSeconds: 1.51, durSeconds: 0.74, midi: 72, amplitude: 0.8 },
      { startSeconds: 2.49, durSeconds: 0.02, midi: 71, amplitude: 0.8 },
    ]
    const analysis = analyzeSource(raw)
    const rhythm = rhythmForAnalysis(analysis)
    const fitted = fitSourceNotes(raw, analysis, C_MAJOR, GROOVE_MAX)

    const grid = rhythm.beatSeconds / 2
    const maxOffset = 1e-6
    for (const note of fitted) {
      const startSteps = (note.startSeconds - rhythm.originSec) / grid
      const durSteps = note.durSeconds / grid
      expect(Math.abs(startSteps - Math.round(startSteps))).toBeLessThan(1e-3)
      expect(Math.abs(durSteps - Math.round(durSteps))).toBeLessThan(1e-3)
      expect(durSteps * grid).toBeGreaterThanOrEqual(grid - maxOffset)
    }
    expect(fitted[4]?.durSeconds).toBeGreaterThanOrEqual(grid - 1e-3)
  })

  it('滑杆越界会被夹回 0–1，不会抛错', () => {
    const raw = melodyC()
    const analysis = analyzeSource(raw)

    expect(() => fitSourceNotes(raw, analysis, C_MAJOR, -3)).not.toThrow()
    expect(() => fitSourceNotes(raw, analysis, C_MAJOR, 99)).not.toThrow()
    const high = fitSourceNotes(raw, analysis, C_MAJOR, 99)
    const max = fitSourceNotes(raw, analysis, C_MAJOR, GROOVE_MAX)
    expect(high).toEqual(max)
  })
})

describe('「明亮 / 忧郁」切换', () => {
  it('切换只换感觉，不改主音；再换一次回来', () => {
    const minor = toggleKeyMode(C_MAJOR)
    expect(minor).toEqual({ tonic: 'C', mode: 'minor' })
    expect(toggleKeyMode(minor)).toEqual(C_MAJOR)
  })

  it('界面文案只用 明亮 / 忧郁，不出现大调小调', () => {
    expect(keyModeLabel(C_MAJOR)).toBe('明亮')
    expect(keyModeLabel({ tonic: 'A', mode: 'minor' })).toBe('忧郁')
  })
})