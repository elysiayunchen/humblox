/**
 * 从逐帧音高概率切出音符——不走起音检测。
 *
 * 为什么要这条路：Basic Pitch 的标准出口是「起音 → 音符」，它对钢琴、吉他这类
 * 有明确起音的乐器很好用，但人哼唱时音与音之间是**滑过去**的，没有清脆的起音。
 * 实测把起音阈值一路放宽到 0.38、最短音符降到 3 帧，40 段 Vocadito 的召回也只从
 * 59% 爬到 64% 就封顶了——再多放出来的只是假音符。
 *
 * 所以换个角度：模型每帧都会给出 88 个音高的概率，那份数据里有「音高在哪儿待了多久」。
 * 音高一变就切一刀，滑音自然会被切成两个音。这是哼唱场景更该用的切法。
 */
import type { RawNote } from './types'

/** 模型帧率：22050 / 256 ≈ 86.13 fps，一帧约 11.6ms */
export const FRAME_RATE = 22050 / 256

/** 模型输出的第 0 个音高是 MIDI 21（A0），一共 88 个音 */
export const MIDI_OFFSET = 21

export interface SegmentOptions {
  /** 每帧最大概率低于这个值就当作静音。太低会把噪音当音，太高会吃掉轻声的音 */
  minConfidence?: number
  /** 一个音至少持续这么多帧。短于此的多半是噪音或滑音的过渡 */
  minFrames?: number
  /** 音高变化超过这么多半音才算换了个音 */
  pitchChangeSemitones?: number
  /** 切出来的音的力度来源：段内最大概率 */
  amplitudeFromMax?: boolean
}

const DEFAULT_MIN_CONFIDENCE = 0.3
const DEFAULT_MIN_FRAMES = 4
const DEFAULT_PITCH_CHANGE = 1

interface FramePeak {
  /** MIDI 音符号，-1 表示这一帧没有可信的音高 */
  midi: number
  confidence: number
}

function peakOf(frame: readonly number[]): FramePeak {
  let bestIndex = -1
  let bestValue = 0
  for (let i = 0; i < frame.length; i += 1) {
    const value = frame[i] ?? 0
    if (value > bestValue) {
      bestValue = value
      bestIndex = i
    }
  }
  if (bestIndex < 0) return { midi: -1, confidence: 0 }
  return { midi: bestIndex + MIDI_OFFSET, confidence: bestValue }
}

/**
 * 切分。
 *
 * 做法很直白：逐帧取最可能的音高，遇到「音高跳了」或者「没声了」就收一段。
 * 段内取各帧音高的中位数作为这个音的音高，避免颤音把段切碎。
 */
export function notesFromPitchFrames(
  frames: readonly (readonly number[])[],
  options: SegmentOptions = {},
): RawNote[] {
  const minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE
  const minFrames = options.minFrames ?? DEFAULT_MIN_FRAMES
  const pitchChange = options.pitchChangeSemitones ?? DEFAULT_PITCH_CHANGE
  const frameSeconds = 1 / FRAME_RATE

  const notes: RawNote[] = []
  /** 当前正在累积的一段 */
  let current: { startFrame: number; midis: number[]; peak: number } | null = null

  const flush = (endFrame: number): void => {
    if (current === null) return
    const lengthFrames = endFrame - current.startFrame
    if (lengthFrames >= minFrames && current.midis.length > 0) {
      // 取中位数：颤音会让帧音高上下摆，中位数比平均更稳
      const sorted = [...current.midis].sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)] ?? 0
      notes.push({
        startSeconds: current.startFrame * frameSeconds,
        durSeconds: lengthFrames * frameSeconds,
        midi: median,
        amplitude: current.peak,
      })
    }
    current = null
  }

  for (const [index, frame] of frames.entries()) {
    const peak = peakOf(frame)

    if (peak.midi < 0 || peak.confidence < minConfidence) {
      flush(index)
      continue
    }

    if (current === null) {
      current = { startFrame: index, midis: [peak.midi], peak: peak.confidence }
      continue
    }

    const reference = current.midis[current.midis.length - 1] ?? peak.midi
    if (Math.abs(peak.midi - reference) > pitchChange) {
      // 音高跳了：收掉上一段，从这里开始新的一段
      flush(index)
      current = { startFrame: index, midis: [peak.midi], peak: peak.confidence }
      continue
    }

    current.midis.push(peak.midi)
    if (peak.confidence > current.peak) current.peak = peak.confidence
  }

  flush(frames.length)
  return notes
}
