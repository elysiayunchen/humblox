import { describe, expect, it } from 'vitest'
import { FRAME_RATE, MIDI_OFFSET, notesFromPitchFrames } from '@core/pitchSegments'

/** 造一帧：指定音高给一个概率，其余为 0 */
function frame(midi: number | null, confidence = 0.9): number[] {
  const out = new Array(88).fill(0)
  if (midi !== null) out[midi - MIDI_OFFSET] = confidence
  return out
}

/** 重复 n 帧 */
function repeat(f: number[], n: number): number[][] {
  return Array.from({ length: n }, () => [...f])
}

const frameSeconds = 1 / FRAME_RATE

describe('从逐帧音高切音符', () => {
  it('空输入不产出音符', () => {
    expect(notesFromPitchFrames([])).toEqual([])
  })

  it('全是静音帧不产出音符', () => {
    expect(notesFromPitchFrames(repeat(frame(null), 30))).toEqual([])
  })

  it('一段稳定的音高变成一个音', () => {
    const notes = notesFromPitchFrames(repeat(frame(60), 20))
    expect(notes).toHaveLength(1)
    expect(notes[0]?.midi).toBe(60)
    expect(notes[0]?.startSeconds).toBeCloseTo(0, 3)
    expect(notes[0]?.durSeconds).toBeCloseTo(20 * frameSeconds, 3)
  })

  it('音高跳了就切一刀——这正是起音检测漏掉的情况', () => {
    const frames = [...repeat(frame(60), 12), ...repeat(frame(64), 12)]
    const notes = notesFromPitchFrames(frames)
    expect(notes).toHaveLength(2)
    expect(notes[0]?.midi).toBe(60)
    expect(notes[1]?.midi).toBe(64)
    expect(notes[1]?.startSeconds).toBeCloseTo(12 * frameSeconds, 3)
  })

  it('中间没声了就切开，不当成一个长音', () => {
    const frames = [...repeat(frame(60), 10), ...repeat(frame(null), 6), ...repeat(frame(60), 10)]
    const notes = notesFromPitchFrames(frames)
    expect(notes).toHaveLength(2)
    expect(notes[1]?.startSeconds).toBeCloseTo(16 * frameSeconds, 3)
  })

  it('太短的段被丢掉，不当作音', () => {
    // 3 帧 = 35ms，低于默认的 4 帧门槛
    const notes = notesFromPitchFrames([...repeat(frame(60), 3), ...repeat(frame(null), 5)])
    expect(notes).toHaveLength(0)
  })

  it('颤音不会把一个音切碎', () => {
    // 音高在 60 / 61 之间来回摆，1 半音以内算同一个音
    const frames = [...repeat(frame(60), 6), ...repeat(frame(61), 6), ...repeat(frame(60), 6)]
    const notes = notesFromPitchFrames(frames)
    expect(notes).toHaveLength(1)
    // 中位数落在 60
    expect(notes[0]?.midi).toBe(60)
  })

  it('音高摆动超过阈值就切开', () => {
    const frames = [...repeat(frame(60), 8), ...repeat(frame(63), 8)]
    const notes = notesFromPitchFrames(frames)
    expect(notes).toHaveLength(2)
    expect(notes.map((n) => n.midi)).toEqual([60, 63])
  })

  it('置信度不够的帧算静音', () => {
    const frames = [...repeat(frame(60, 0.9), 10), ...repeat(frame(62, 0.1), 10)]
    const notes = notesFromPitchFrames(frames)
    expect(notes).toHaveLength(1)
    expect(notes[0]?.midi).toBe(60)
  })

  it('力度取段内最大置信度', () => {
    const frames = [...repeat(frame(60, 0.4), 5), ...repeat(frame(60, 0.95), 5)]
    const notes = notesFromPitchFrames(frames)
    expect(notes[0]?.amplitude).toBeCloseTo(0.95, 2)
  })

  it('低音区和高音区都能落到正确的音符号', () => {
    const low = notesFromPitchFrames(repeat(frame(21), 10))
    const high = notesFromPitchFrames(repeat(frame(108), 10))
    expect(low[0]?.midi).toBe(21)
    expect(high[0]?.midi).toBe(108)
  })

  it('一口气唱三个音就切出三个', () => {
    const frames = [
      ...repeat(frame(62), 10),
      ...repeat(frame(65), 10),
      ...repeat(frame(69), 10),
    ]
    const notes = notesFromPitchFrames(frames)
    expect(notes.map((n) => n.midi)).toEqual([62, 65, 69])
    expect(notes.map((n) => Math.round(n.startSeconds / frameSeconds))).toEqual([0, 10, 20])
  })
})
