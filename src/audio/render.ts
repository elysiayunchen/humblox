/**
 * 离线渲染：把时间轴上的所有轨道，用各自的音色渲染成一段真实音频。
 *
 * 和实时播放的区别就在「谁在算」：实时播放交给声卡按秒推进，
 * 导出不能等——用 OfflineAudioContext 让浏览器尽快算完。
 * 一张 30 秒的曲子通常一两秒就能渲染完。
 *
 * 三个必须处理的地方：
 * - **共用同一个起点**。和实时多轨播放一样，各自「现在开始」会错位。
 * - **尾音要留够**。最后一个音被切断是导出最容易出的毛病。
 * - **叠加会爆**。多条轨同时响，样本相加会超过 1，必须在最后限幅。
 */
import {
  scheduleTimeline,
  timelineDurationSec,
  type NoteSource,
  type Track,
} from '@core/timeline'
import { encodeWav } from '@core/wav'
import type { RawNote } from '@core/types'
import { loadInstrument, type SamplePool } from './instruments'

/** 导出采样率。固定 44.1k，和大多数播放器与剪辑软件的默认一致。 */
export const EXPORT_SAMPLE_RATE = 44100

/** 最后一个音结束后还要留多久，让余音自然衰减 */
const TAIL_SEC = 2.5

/** 起音包络，和实时播放保持一致：极短的上冲，避免爆音 */
const ATTACK_SEC = 0.008

/** 单轨播放音量，和实时播放一致 */
const TRACK_VOLUME = 0.55

/** 归一化后的目标峰值，约 -0.4 dB，留一点余量防止转码时削波 */
const TARGET_PEAK = 0.95

export interface RenderOptions {
  sampleRate?: number
  /** 结尾留多久，秒 */
  tailSec?: number
  /** 渲染进度 0–1。离线渲染拿不到进度，这个参数只用于「准备音色」阶段 */
  onProgress?: (ratio: number) => void
}

export interface RenderResult {
  /** 单声道样本，-1..1 */
  samples: Float32Array
  sampleRate: number
  durationSec: number
  /** 峰值缩放前的最大值，超过 1 说明做过限幅 */
  rawPeak: number
  /** 用到了哪些音色 */
  instrumentIds: string[]
}

/** 找离目标音高最近的采样。和播放器同一套规则：每三个半音一个采样。 */
function nearestSample(pool: SamplePool, midi: number): [number, AudioBuffer] {
  let best = pool[0]!
  let bestDistance = Math.abs(best[0] - midi)
  for (const entry of pool) {
    const distance = Math.abs(entry[0] - midi)
    if (distance < bestDistance) {
      best = entry
      bestDistance = distance
    }
  }
  return best
}

/**
 * 把一条轨道的音符排到离线上下文里。
 *
 * 注意播放时长 = 音符时长 + 0.4 秒，和实时播放一致——
 * 那是给采样自身的衰减留的余地，切在这儿听起来才是自然收尾。
 */
function scheduleNotes(
  ctx: OfflineAudioContext,
  pool: SamplePool,
  notes: readonly RawNote[],
  startAt: number,
): void {
  for (const note of notes) {
    const [sampleMidi, buffer] = nearestSample(pool, note.midi)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = 2 ** ((note.midi - sampleMidi) / 12)

    const gain = ctx.createGain()
    const peak = Math.min(note.amplitude + 0.35, 1) * TRACK_VOLUME
    const noteStart = startAt + note.startSeconds
    gain.gain.setValueAtTime(0, noteStart)
    gain.gain.linearRampToValueAtTime(peak, noteStart + ATTACK_SEC)

    source.connect(gain)
    gain.connect(ctx.destination)
    source.start(noteStart)
    source.stop(noteStart + Math.max(note.durSeconds, 0.12) + 0.4)
  }
}

/**
 * 渲染整条时间轴。
 *
 * @param tracks 轨道
 * @param sources 录音池
 */
export async function renderTimeline(
  tracks: readonly Track[],
  sources: ReadonlyMap<string, NoteSource>,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const sampleRate = options.sampleRate ?? EXPORT_SAMPLE_RATE
  const tailSec = options.tailSec ?? TAIL_SEC

  const scheduled = scheduleTimeline(tracks, sources).filter((item) => item.notes.length > 0)
  const instrumentIds = [...new Set(scheduled.map((item) => item.instrumentId))]

  // 音色要先备齐：离线上下文里再去 fetch 就来不及了
  const pools = new Map<string, SamplePool>()
  for (const [index, id] of instrumentIds.entries()) {
    pools.set(id, await loadInstrument(id))
    options.onProgress?.((index + 1) / Math.max(instrumentIds.length, 1))
  }

  const musicDuration = timelineDurationSec(tracks)
  const totalSec = Math.max(musicDuration + tailSec, 0.1)
  const frames = Math.max(Math.ceil(totalSec * sampleRate), 1)

  const ctx = new OfflineAudioContext(1, frames, sampleRate)
  for (const item of scheduled) {
    const pool = pools.get(item.instrumentId)
    if (pool === undefined) continue
    scheduleNotes(ctx, pool, item.notes, 0)
  }

  const rendered = await ctx.startRendering()
  const channel = rendered.getChannelData(0)
  const samples = new Float32Array(channel.length)
  samples.set(channel)

  /*
   * 归一化到 -0.4 dB。
   *
   * 这一步不是可选的：soundfont 采样本身的电平只有峰值的百分之几，
   * 再乘上每音的力度和 0.55 的音量，导出的成品只有 -31 dB 左右——
   * 实测峰值 912/32767，插到任何播放器里都像没声。
   *
   * 用整体线性缩放而不是压缩器：动态关系原样保留，只是把整首抬高，
   * 导出的是成品，不该比播放器里的听着小一截。
   */
  let rawPeak = 0
  for (const value of samples) {
    const magnitude = Math.abs(value)
    if (magnitude > rawPeak) rawPeak = magnitude
  }
  if (rawPeak > 1e-6) {
    const scale = TARGET_PEAK / rawPeak
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = (samples[i] ?? 0) * scale
    }
  }

  return {
    samples,
    sampleRate,
    durationSec: samples.length / sampleRate,
    rawPeak,
    instrumentIds,
  }
}

/** 把渲染结果直接包成 WAV 文件，省得调用方还要记住传哪个采样率。 */
export function renderToWav(result: RenderResult): ArrayBuffer {
  return encodeWav(result.samples, result.sampleRate)
}
