import type { RawNote } from './types'

const MIN_SUPPLEMENT_AMPLITUDE = 0.45
const MIN_LOW_SUPPLEMENT_AMPLITUDE = 0.35

export interface PitchGapFillOptions {
  /** 留在既有音符前后的缓冲，避免把同一个音的起止碎片补成重叠音。 */
  edgePaddingSeconds?: number
  /** 太短的空档只当作边界误差，不单独补音。 */
  minSegmentSeconds?: number
}

/**
 * 把稳定音高轨迹切出的音符补进模型结果没有覆盖的时间段。
 *
 * 这只补空档，不在已有音符上叠加第二个音。人声的基频轨迹可用于找回长而稳定的漏音，
 * 同时避免把颤音、短促气声或起止边界变成额外积木。
 */
export function fillPitchGaps(
  backbone: readonly RawNote[],
  candidates: readonly RawNote[],
  options: PitchGapFillOptions = {},
): RawNote[] {
  const edgePadding = options.edgePaddingSeconds ?? 0.03
  const minSegment = options.minSegmentSeconds ?? 0.18
  const coveredNotes = [...backbone].sort((a, b) => a.startSeconds - b.startSeconds)
  const result = [...backbone]
  const sortedCandidates = candidates
    .filter(
      (note) =>
        note.amplitude >=
        (note.midi <= 52 ? MIN_LOW_SUPPLEMENT_AMPLITUDE : MIN_SUPPLEMENT_AMPLITUDE),
    )
    .sort((a, b) => a.startSeconds - b.startSeconds)

  for (const candidate of sortedCandidates) {
    const candidateEnd = candidate.startSeconds + candidate.durSeconds
    let uncovered = [{ start: candidate.startSeconds, end: candidateEnd }]

    for (const note of coveredNotes) {
      const coveredStart = Math.max(0, note.startSeconds - edgePadding)
      const coveredEnd = note.startSeconds + note.durSeconds + edgePadding
      const next: Array<{ start: number; end: number }> = []

      for (const segment of uncovered) {
        if (coveredEnd <= segment.start || coveredStart >= segment.end) {
          next.push(segment)
          continue
        }

        if (coveredStart > segment.start) {
          next.push({ start: segment.start, end: Math.min(coveredStart, segment.end) })
        }
        if (coveredEnd < segment.end) {
          next.push({ start: Math.max(coveredEnd, segment.start), end: segment.end })
        }
      }

      uncovered = next
      if (uncovered.length === 0) break
    }

    for (const segment of uncovered) {
      const duration = segment.end - segment.start
      if (duration < minSegment) continue

      const note = {
        ...candidate,
        startSeconds: segment.start,
        durSeconds: duration,
      }
      result.push(note)
      coveredNotes.push(note)
      coveredNotes.sort((a, b) => a.startSeconds - b.startSeconds)
    }
  }

  return result.sort((a, b) => a.startSeconds - b.startSeconds)
}
