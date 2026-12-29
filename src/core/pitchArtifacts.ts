import { midiToHz } from './pitch'
import type { RawNote } from './types'

const MIN_HARMONIC_MIDI = 65
const MAX_HARMONIC_DURATION_SEC = 0.1
const MAX_HARMONIC_AMPLITUDE = 0.4
const MIN_HARMONIC_NUMBER = 2
const MAX_HARMONIC_NUMBER = 8
const HARMONIC_TOLERANCE_SEMITONES = 0.5
const MIN_OVERLAP_RATIO = 0.6

/**
 * 丢掉与更低稳定基频同步、又符合整数倍频率关系的短弱高音伪影。
 *
 * 人声单旋律里，短促谐波有时会被多音模型当成独立高音。只过滤低响、短时、
 * 与原声基频同步的候选，稳定高音和音量充足的高音继续保留。
 */
export function removeHarmonicArtifacts(
  notes: readonly RawNote[],
  stableFundamentals: readonly RawNote[],
): RawNote[] {
  return notes.filter((note) => {
    if (
      note.midi < MIN_HARMONIC_MIDI ||
      note.durSeconds > MAX_HARMONIC_DURATION_SEC ||
      note.amplitude >= MAX_HARMONIC_AMPLITUDE
    ) {
      return true
    }

    return !stableFundamentals.some((fundamental) => {
      if (fundamental.midi >= note.midi) return false

      const overlapStart = Math.max(note.startSeconds, fundamental.startSeconds)
      const overlapEnd = Math.min(
        note.startSeconds + note.durSeconds,
        fundamental.startSeconds + fundamental.durSeconds,
      )
      const overlap = overlapEnd - overlapStart
      if (overlap < note.durSeconds * MIN_OVERLAP_RATIO) return false

      const frequencyRatio = midiToHz(note.midi) / midiToHz(fundamental.midi)
      const harmonicNumber = Math.round(frequencyRatio)
      if (harmonicNumber < MIN_HARMONIC_NUMBER || harmonicNumber > MAX_HARMONIC_NUMBER) {
        return false
      }

      const pitchDeviation = Math.abs(12 * Math.log2(frequencyRatio / harmonicNumber))
      if (pitchDeviation > HARMONIC_TOLERANCE_SEMITONES) return false

      return !stableFundamentals.some(
        (possibleHighNote) =>
          possibleHighNote.midi === note.midi &&
          possibleHighNote.startSeconds < note.startSeconds + note.durSeconds &&
          possibleHighNote.startSeconds + possibleHighNote.durSeconds > note.startSeconds,
      )
    })
  })
}
