/**
 * 极简试听器：用三角波把音符序列弹出来，只为了判断「转谱对不对」。
 *
 * M0 阶段不引采样音色——这里要的是确定性，不是音色。真正的采样音源在
 * M1 之后由 audio/instruments 接管。
 */
import { midiToHz } from '@core/pitch'
import type { RawNote } from '@core/types'

export interface PlaybackHandle {
  /** 立即停止，已排程的音符全部掐断 */
  stop: () => void
  /** 整段播放时长，秒 */
  duration: number
}

let sharedContext: AudioContext | null = null

function getContext(): AudioContext {
  if (sharedContext === null) {
    sharedContext = new AudioContext()
  }
  return sharedContext
}

/**
 * 播放一段音符。返回句柄，调用 stop() 会立刻静音。
 * 时间原点是对齐到 RawNote.startSeconds 的 0 秒。
 */
export function playNotes(notes: readonly RawNote[], volume = 0.18): PlaybackHandle {
  const ctx = getContext()
  void ctx.resume()

  const startAt = ctx.currentTime + 0.1
  const master = ctx.createGain()
  master.gain.value = volume
  master.connect(ctx.destination)

  const oscillators: OscillatorNode[] = []
  let lastEnd = startAt

  for (const note of notes) {
    const t0 = startAt + Math.max(note.startSeconds, 0)
    // 极短的音符听不出音高，给一个 40ms 的地板
    const t1 = t0 + Math.max(note.durSeconds, 0.04)

    const osc = ctx.createOscillator()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(midiToHz(note.midi), t0)

    const env = ctx.createGain()
    env.gain.setValueAtTime(0, t0)
    env.gain.linearRampToValueAtTime(Math.min(note.amplitude + 0.2, 1), t0 + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, t1)

    osc.connect(env)
    env.connect(master)
    osc.start(t0)
    osc.stop(t1 + 0.02)

    oscillators.push(osc)
    lastEnd = Math.max(lastEnd, t1)
  }

  return {
    duration: lastEnd - startAt,
    stop: () => {
      for (const osc of oscillators) {
        try {
          osc.stop()
        } catch {
          // 已经停过的 oscillator 再 stop 会抛，忽略即可
        }
        osc.disconnect()
      }
      master.disconnect()
    },
  }
}
