/**
 * 节拍内核（M3）：从音符起点估速度、找拍点，再做量化与整小节吸附。
 *
 * 全是纯函数，不碰浏览器 API。输入是转谱出来的 RawNote（时间单位秒），
 * 返回新数组，不改原对象。
 *
 * 术语（仅代码内）：
 * - 速度：界面上的「快 / 慢」，这里叫 bpm；
 * - 量化：界面上的「整齐 / 自然」滑杆，strength 1 = 完全对齐网格，0 = 原样不动；
 * - 小节：固定四拍子（PLAN 6.4），一小节 = 4 拍。
 *
 * 已知边界（D-023）：
 * - 全是等长短音（比如清一色八分音符）时，速度可能被认成两倍；界面上用「快 / 慢」滑杆改。
 * - 音符太少（少于 3 个起音）不给速度，返回占位结果与 zero 把握，界面走「跟着感觉点几下」。
 */
import type { RawNote } from './types'

export interface RhythmOptions {
  minBpm?: number
  maxBpm?: number
}

/** 一段旋律的节拍分析结果 */
export interface TempoTrack {
  /** 每分钟拍数 */
  bpm: number
  /** 一拍多少秒 */
  beatSeconds: number
  /** 第一个拍点的时间（秒），在 [0, beatSeconds) 内；后续拍点 = originSec + k * beatSeconds */
  originSec: number
  /** 0 到 1；音符起音贴着拍点的程度，越低越不可信 */
  confidence: number
}

export const DEFAULT_MIN_BPM = 60
export const DEFAULT_MAX_BPM = 180
export const BEATS_PER_BAR = 4
/** 量化网格：每拍切两份（八分音符） */
export const DEFAULT_SUBDIVISION = 2

const DEFAULT_RHYTHM: TempoTrack = {
  bpm: 120,
  beatSeconds: 0.5,
  originSec: 0,
  confidence: 0,
}

/** 包络采样间隔（秒）与平滑核宽度（秒） */
const ENVELOPE_DT = 0.01
const ENVELOPE_SIGMA = 0.025
/** 起音间隔小于这个值（秒）视为同一下手，合并 */
const MIN_ONSET_GAP = 0.05
/** 最小起音数，低于它不给速度 */
const MIN_ONSETS = 3
/** 认为「也是周期峰」的门槛：最大自相关的这个比例以上 */
const PEAK_RATIO = 0.85

interface Onset {
  t: number
  weight: number
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(value, 0), 1)
}

/** 从音符里取起音：时间排序、按 0.05s 合并同一下手，权重 = 响度 × 时长的平方根 */
export function extractOnsets(notes: readonly RawNote[]): Onset[] {
  const sorted = notes
    .filter(n => Number.isFinite(n.startSeconds) && Number.isFinite(n.midi))
    .map(n => ({
      t: n.startSeconds,
      weight: Math.max(0.01, n.amplitude) * Math.sqrt(Math.max(0.05, Number.isFinite(n.durSeconds) ? n.durSeconds : 0.05)),
    }))
    .sort((a, b) => a.t - b.t)

  const out: Onset[] = []
  for (const item of sorted) {
    const last = out[out.length - 1]
    if (last !== undefined && item.t - last.t < MIN_ONSET_GAP) {
      last.weight = Math.max(last.weight, item.weight)
      continue
    }
    out.push({ ...item })
  }
  return out
}

/** 把起音摊成 100Hz 的高斯包络，供自相关用 */
function buildEnvelope(onsets: readonly Onset[]): number[] {
  const last = onsets[onsets.length - 1]
  if (last === undefined) return []
  // 末尾多留一拍半的空白，保证自相关在最大周期处也有足够重叠
  const tailSec = Math.max(1.2, (DEFAULT_MIN_BPM ? 60 / DEFAULT_MIN_BPM : 1) * 1.2)
  const length = Math.floor((last.t + tailSec) / ENVELOPE_DT) + 1
  const env = new Array<number>(length).fill(0)
  const reach = Math.ceil((ENVELOPE_SIGMA * 3) / ENVELOPE_DT)
  for (const onset of onsets) {
    const center = Math.round(onset.t / ENVELOPE_DT)
    for (let k = Math.max(0, center - reach); k <= Math.min(length - 1, center + reach); k += 1) {
      const x = (k - center) * ENVELOPE_DT
      env[k] = (env[k] ?? 0) + onset.weight * Math.exp(-0.5 * (x / ENVELOPE_SIGMA) ** 2)
    }
  }
  return env
}

/** 归一化自相关：A[lag] = Σ env[i]·env[i+lag] / sqrt(Σ env[i]²·Σ env[i+lag]²) */
function autocorrelation(env: readonly number[], maxLag: number): number[] {
  const n = env.length
  const out = new Array<number>(maxLag + 1).fill(0)
  for (let lag = 1; lag <= maxLag; lag += 1) {
    let num = 0
    let denA = 0
    let denB = 0
    for (let i = 0; i + lag < n; i += 1) {
      const a = env[i] ?? 0
      const b = env[i + lag] ?? 0
      num += a * b
      denA += a * a
      denB += b * b
    }
    const den = Math.sqrt(denA * denB)
    out[lag] = den > 1e-12 ? num / den : 0
  }
  return out
}

/** 在 [startLag, endLag] 里按连续 lag（秒）线性插值取自相关值 */
function interpolateLag(ac: readonly number[], lagSec: number): number {
  const exact = lagSec / ENVELOPE_DT
  const lo = Math.floor(exact)
  const frac = exact - lo
  const a = ac[lo] ?? 0
  const b = ac[lo + 1] ?? a
  return a + (b - a) * frac
}

/** 在给定周期下，找让起音最贴拍点的相位，返回相位与平均贴拍度（-1 到 1） */
function bestPhase(onsets: readonly Onset[], period: number): { phase: number; alignment: number } {
  let totalWeight = 0
  for (const onset of onsets) totalWeight += onset.weight
  if (totalWeight <= 0) return { phase: 0, alignment: 0 }

  let bestPhaseSec = 0
  let best = -Infinity
  const steps = 200
  for (let s = 0; s < steps; s += 1) {
    const phase = (s / steps) * period
    let sum = 0
    for (const onset of onsets) {
      sum += onset.weight * Math.cos((2 * Math.PI * (onset.t - phase)) / period)
    }
    const normalized = sum / totalWeight
    if (normalized > best) {
      best = normalized
      bestPhaseSec = phase
    }
  }
  return { phase: bestPhaseSec, alignment: best }
}

/**
 * 节拍分析：估速度、定拍点、给把握度。
 *
 * 做法：起音摊成高斯包络 → 归一化自相关 → 在 [minBpm, maxBpm] 对应的周期范围里找峰。
 * 多个周期峰（真实周期的整数倍）都接近最大时，取**最小**的那个周期，也就是不把速度认成一半；
 * 若整段都是等长短音，可能认成两倍（见文件头已知边界）。
 */
export function analyzeRhythm(notes: readonly RawNote[], options: RhythmOptions = {}): TempoTrack {
  const minBpm = options.minBpm ?? DEFAULT_MIN_BPM
  const maxBpm = options.maxBpm ?? DEFAULT_MAX_BPM
  if (!(minBpm > 0) || !(maxBpm >= minBpm)) return { ...DEFAULT_RHYTHM }

  const onsets = extractOnsets(notes)
  const first = onsets[0]
  if (onsets.length < MIN_ONSETS || first === undefined) {
    return {
      ...DEFAULT_RHYTHM,
      originSec: first === undefined ? 0 : ((first.t % DEFAULT_RHYTHM.beatSeconds) + DEFAULT_RHYTHM.beatSeconds) % DEFAULT_RHYTHM.beatSeconds,
    }
  }

  const env = buildEnvelope(onsets)
  const minLag = Math.max(1, Math.floor(60 / (maxBpm * ENVELOPE_DT)))
  const maxLag = Math.max(minLag + 1, Math.ceil(60 / (minBpm * ENVELOPE_DT)))
  const ac = autocorrelation(env, maxLag + 2)

  let maxAc = 0
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const value = ac[lag] ?? 0
    if (value > maxAc) maxAc = value
  }
  if (maxAc <= 1e-6) return { ...DEFAULT_RHYTHM }

  // 取最小的「够高」的峰，避免把速度认成一半
  let chosenLag = minLag
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const value = ac[lag] ?? 0
    const prev = ac[lag - 1] ?? 0
    const next = ac[lag + 1] ?? 0
    if (value >= PEAK_RATIO * maxAc && value >= prev && value >= next) {
      chosenLag = lag
      break
    }
  }

  // 在峰附近按秒精修：以 0.002s 步长找自相关最大处，把 BPM 精度拉到 ±0.5 以内
  let refinedLag = chosenLag * ENVELOPE_DT
  let refinedValue = ac[chosenLag] ?? 0
  for (let delta = -2; delta <= 2; delta += 0.1) {
    const lagSec = chosenLag * ENVELOPE_DT + delta * ENVELOPE_DT
    if (lagSec <= 0) continue
    const value = interpolateLag(ac, lagSec)
    if (value > refinedValue) {
      refinedValue = value
      refinedLag = lagSec
    }
  }

  let bpm = 60 / refinedLag
  // 约束回范围内（精修越界时夹回来）
  bpm = Math.min(Math.max(bpm, minBpm), maxBpm)
  bpm = Math.round(bpm * 10) / 10
  const beatSeconds = 60 / bpm

  const { phase, alignment } = bestPhase(onsets, beatSeconds)
  const originSec = ((phase % beatSeconds) + beatSeconds) % beatSeconds

  // 完美贴拍的 alignment = 1；完全随机约 0。0.2 以下算没把握，映射到 0–1
  const confidence = clamp01((alignment - 0.2) / 0.8)

  return { bpm, beatSeconds, originSec, confidence }
}

/** 量化网格：每拍切几份，默认两份（八分音符） */
export function gridSeconds(rhythm: TempoTrack, subdivision: number = DEFAULT_SUBDIVISION): number {
  const sub = Number.isFinite(subdivision) && subdivision > 0 ? subdivision : DEFAULT_SUBDIVISION
  return rhythm.beatSeconds / sub
}

function nearestGrid(value: number, origin: number, grid: number): number {
  return origin + Math.round((value - origin) / grid) * grid
}

/**
 * 量化：把音符的起点和终点按 strength 往网格上拉。
 *
 * - strength = 0（「自然」）：原样复制，不吸附；
 * - strength = 1（「整齐」）：起点、终点落到最近的网格线上，时值不足一条网格线的补到一条；
 * - 中间值按比例插值，界面滑杆直接用。
 *
 * 返回新数组，不改原数组。
 */
export function quantizeNotes(
  notes: readonly RawNote[],
  rhythm: TempoTrack,
  strength: number,
  options: { subdivision?: number } = {},
): RawNote[] {
  const amount = clamp01(strength)
  const grid = gridSeconds(rhythm, options.subdivision)
  const origin = rhythm.originSec

  return notes.map(note => {
    const start = note.startSeconds
    const end = start + Math.max(0, note.durSeconds)
    if (amount === 0 || !(grid > 0)) return { ...note }

    const qStart = nearestGrid(start, origin, grid)
    let qEnd = nearestGrid(end, origin, grid)
    if (qEnd <= qStart) qEnd = qStart + grid

    const targetStart = start + amount * (qStart - start)
    const targetEnd = end + amount * (qEnd - end)
    const newStart = Math.max(0, targetStart)
    const newDur = Math.max(0.05, targetEnd - newStart)
    return { ...note, startSeconds: newStart, durSeconds: newDur }
  })
}

/** 一小节多少秒（固定四拍子） */
export function barSeconds(rhythm: TempoTrack): number {
  return rhythm.beatSeconds * BEATS_PER_BAR
}

/** 把时间点吸到最近的拍点 */
export function snapToBeatSec(value: number, rhythm: TempoTrack): number {
  const beat = rhythm.beatSeconds
  if (!(beat > 0)) return value
  return rhythm.originSec + Math.round((value - rhythm.originSec) / beat) * beat
}

/** 一段时长要占几个整小节（不足一小节算一小节；0 时长算 0 小节） */
export function barsForDuration(durationSec: number, rhythm: TempoTrack): number {
  const bar = barSeconds(rhythm)
  if (!(bar > 0) || !(durationSec > 0)) return 0
  return Math.max(1, Math.ceil(durationSec / bar - 1e-9))
}

/** 把一段时长补齐到整小节 */
export function barAlignedDuration(durationSec: number, rhythm: TempoTrack): number {
  return barsForDuration(durationSec, rhythm) * barSeconds(rhythm)
}

/**
 * 整小节吸附：往最近的整小节线上吸。
 * 积木拖动、复制、裁剪后的落点都用它，保证「所有积木对齐到整小节」（M3 验收）。
 */
export function snapToBarSec(value: number, rhythm: TempoTrack): number {
  const bar = barSeconds(rhythm)
  if (!(bar > 0)) return value
  return Math.round(value / bar) * bar
}

/** 整小节向上吸附：接续下一块积木时用，不压上一块尾巴 */
export function snapUpToBarSec(value: number, rhythm: TempoTrack): number {
  const bar = barSeconds(rhythm)
  if (!(bar > 0)) return value
  return Math.ceil(value / bar - 1e-9) * bar
}

/**
 * 列出 [fromSec, toSec] 区间里的拍点时间，供界面画节拍线。
 * 超过 2000 个拍点时截断，避免极端长工程卡住渲染。
 */
export function beatTimesInRange(rhythm: TempoTrack, fromSec: number, toSec: number): number[] {
  const beat = rhythm.beatSeconds
  if (!(beat > 0) || !(toSec > fromSec)) return []
  const firstIndex = Math.ceil((fromSec - rhythm.originSec) / beat - 1e-9)
  const out: number[] = []
  for (let k = firstIndex; k < firstIndex + 2000; k += 1) {
    const t = rhythm.originSec + k * beat
    if (t > toSec + 1e-9) break
    if (t >= fromSec - 1e-9) out.push(t)
  }
  return out
}