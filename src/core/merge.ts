/**
 * 转谱结果的整理。
 *
 * Basic Pitch 对持续音很敏感：一个哼了一秒的音，会吐出十几个几十毫秒的碎片，
 * 颤音和气声都会让它重新起一次音。片段如果带着这种碎片进拼歌板，看起来像噪音，
 * 也没法对齐拍子。所以进工程之前必须先合并。
 *
 * 这里只做「合并」这一个动作，量化与贴调属于乐理层，不在这。
 */
import type { RawNote } from './types'

export interface MergeOptions {
  /** 同音高的两个音之间允许的最大空隙，秒。超过这个空隙就算两个音。 */
  maxGapSeconds?: number
  /** 判定「同音高」的容差，单位是半音。0.5 表示四分之一音以内都算同一个音。 */
  pitchTolerance?: number
}

const DEFAULT_MAX_GAP = 0.06
const DEFAULT_PITCH_TOLERANCE = 0.5

/**
 * 合并相邻的同音高碎片。
 *
 * 返回新数组，不改动入参；输出按起点升序排列。
 */
export function mergeAdjacentSamePitch(
  notes: readonly RawNote[],
  options: MergeOptions = {},
): RawNote[] {
  const maxGap = options.maxGapSeconds ?? DEFAULT_MAX_GAP
  const tolerance = options.pitchTolerance ?? DEFAULT_PITCH_TOLERANCE

  const sorted = [...notes].sort((a, b) => a.startSeconds - b.startSeconds)
  const merged: RawNote[] = []

  for (const note of sorted) {
    const last = merged[merged.length - 1]
    if (last !== undefined) {
      const lastEnd = last.startSeconds + last.durSeconds
      const samePitch = Math.abs(last.midi - note.midi) <= tolerance
      const gap = note.startSeconds - lastEnd
      if (samePitch && gap <= maxGap) {
        const noteEnd = note.startSeconds + note.durSeconds
        merged[merged.length - 1] = {
          startSeconds: last.startSeconds,
          durSeconds: Math.max(lastEnd, noteEnd) - last.startSeconds,
          midi: last.midi,
          amplitude: Math.max(last.amplitude, note.amplitude),
        }
        continue
      }
    }
    merged.push({ ...note })
  }

  return merged
}

/**
 * 丢掉过短或过弱的音。
 *
 * 气声、辅音、以及滑音的尾巴都会产生这种东西。它们不影响音高轮廓，
 * 但会让后续的节拍估计抓错拍点。
 */
export function pruneWeakNotes(
  notes: readonly RawNote[],
  options: { minDurationSeconds?: number; minAmplitude?: number } = {},
): RawNote[] {
  const minDur = options.minDurationSeconds ?? 0.05
  const minAmp = options.minAmplitude ?? 0.02
  return notes.filter((note) => note.durSeconds >= minDur && note.amplitude >= minAmp)
}
