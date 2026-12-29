import { describe, expect, it } from 'vitest'
import { fillPitchGaps } from '@core/pitchGapFill'
import { detectStablePitchNotes } from '@transcribe/pitchSupplement'

const SAMPLE_RATE = 22_050

function sine(midi: number, durationSeconds: number, amplitude = 0.12): Float32Array {
  const length = Math.ceil(SAMPLE_RATE * durationSeconds)
  const samples = new Float32Array(length)
  const frequency = 440 * 2 ** ((midi - 69) / 12)
  for (let index = 0; index < length; index += 1) {
    samples[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / SAMPLE_RATE)
  }
  return samples
}

describe('从原声提取稳定基频候选', () => {
  it('稳定长音能返回正确音高和大致时值', () => {
    const notes = detectStablePitchNotes(sine(69, 0.6), SAMPLE_RATE, -20)

    expect(notes).toHaveLength(1)
    expect(notes[0]?.midi).toBe(69)
    expect(notes[0]?.startSeconds).toBeCloseTo(0.05, 1)
    expect(notes[0]?.durSeconds).toBeGreaterThan(0.45)
  })

  it('静音和过短的片段不返回候选音', () => {
    const silence = new Float32Array(SAMPLE_RATE)
    const shortNote = sine(60, 0.1)

    expect(detectStablePitchNotes(silence, SAMPLE_RATE, -80)).toEqual([])
    expect(detectStablePitchNotes(shortNote, SAMPLE_RATE, -20)).toEqual([])
  })

  it('很弱的稳定窄带音只用于谐波核对，不会补进工程', () => {
    const candidates = detectStablePitchNotes(sine(69, 0.6, 0.04), SAMPLE_RATE, -20)

    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.amplitude).toBeLessThan(0.45)
    expect(fillPitchGaps([], candidates)).toEqual([])
  })
})
