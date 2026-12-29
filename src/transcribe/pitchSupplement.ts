import { PitchDetector } from 'pitchy'
import { mergeAdjacentSamePitch } from '@core/merge'
import type { RawNote } from '@core/types'

const FRAME_SIZE = 2048
const HOP_SIZE = 220
const MIN_CLARITY = 0.85
const MIN_RMS = 0.008
const MIN_HZ = 55
const MAX_HZ = 1500
const MAX_FRAME_GAP_SECONDS = 0.025
const MERGE_GAP_SECONDS = 0.08
const MIN_STABLE_NOTE_SECONDS = 0.18
const MIN_REFERENCE_AMPLITUDE = 0.15

interface ActivePitch {
  startSeconds: number
  lastSeconds: number
  midi: number
  amplitudeTotal: number
  frameCount: number
}

/** 从原声里取稳定单音基频，供转谱结果的空档复核使用。 */
export function detectStablePitchNotes(
  samples: Float32Array,
  sampleRate: number,
  referenceSignalDb: number,
): RawNote[] {
  if (samples.length < FRAME_SIZE || sampleRate <= 0) return []

  const detector = PitchDetector.forFloat32Array(FRAME_SIZE)
  const hopSeconds = HOP_SIZE / sampleRate
  const signalRms = 10 ** (referenceSignalDb / 20)
  const candidates: RawNote[] = []
  let active: ActivePitch | null = null

  const finish = (): void => {
    if (active === null) return

    const duration = active.lastSeconds + hopSeconds - active.startSeconds
    if (duration >= HOP_SIZE / sampleRate) {
      candidates.push({
        startSeconds: active.startSeconds,
        durSeconds: duration,
        midi: active.midi,
        amplitude: Math.min(1, (active.amplitudeTotal / active.frameCount) / signalRms),
      })
    }
    active = null
  }

  for (let offset = 0; offset + FRAME_SIZE <= samples.length; offset += HOP_SIZE) {
    const frame = samples.subarray(offset, offset + FRAME_SIZE)
    let squareSum = 0
    for (const value of frame) squareSum += value * value
    const rms = Math.sqrt(squareSum / frame.length)
    const [hz, clarity] = detector.findPitch(frame, sampleRate)
    const time = (offset + FRAME_SIZE / 2) / sampleRate
    const hasStablePitch =
      clarity >= MIN_CLARITY && rms > MIN_RMS && hz >= MIN_HZ && hz <= MAX_HZ

    if (!hasStablePitch) {
      if (active !== null && time - active.lastSeconds > MAX_FRAME_GAP_SECONDS) finish()
      continue
    }

    const midi = Math.round(69 + 12 * Math.log2(hz / 440))
    if (
      active === null ||
      active.midi !== midi ||
      time - active.lastSeconds > MAX_FRAME_GAP_SECONDS
    ) {
      finish()
      active = {
        startSeconds: time,
        lastSeconds: time,
        midi,
        amplitudeTotal: rms,
        frameCount: 1,
      }
      continue
    }

    active.lastSeconds = time
    active.amplitudeTotal += rms
    active.frameCount += 1
  }
  finish()

  return mergeAdjacentSamePitch(candidates, {
    maxGapSeconds: MERGE_GAP_SECONDS,
    pitchTolerance: 0.5,
  }).filter(
    (note) =>
      note.durSeconds >= MIN_STABLE_NOTE_SECONDS &&
      note.amplitude >= MIN_REFERENCE_AMPLITUDE,
  )
}
