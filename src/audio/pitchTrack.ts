/**
 * 录音过程中的音高轨迹。
 *
 * 只做一件事：按时间顺序累积 YIN 检测出的音高点，供实时音高线绘制。
 * 检测不出音高的时刻也记一个 null——断点要画成空隙，不能连成一条假线。
 */

export interface PitchPoint {
  /** 相对录音开始的秒数 */
  t: number
  /** 音高 Hz。检测不可信时为 null */
  hz: number | null
}

export interface PitchTrack {
  push: (t: number, hz: number | null) => void
  clear: () => void
  /** 直接拿内部数组，绘制时避免每帧复制 */
  points: readonly PitchPoint[]
  /** 最后一个点的时间，用作"现在" */
  now: () => number
}

export function createPitchTrack(): PitchTrack {
  const points: PitchPoint[] = []
  return {
    points,
    push: (t, hz) => {
      points.push({ t, hz })
    },
    clear: () => {
      points.length = 0
    },
    now: () => (points.length === 0 ? 0 : (points[points.length - 1]?.t ?? 0)),
  }
}

/** 把 Hz 换成 MIDI 音符号（带小数）。0 或负数返回 null。 */
export function hzToMidiOrNull(hz: number | null): number | null {
  if (hz === null || hz <= 0) return null
  return 69 + 12 * Math.log2(hz / 440)
}
