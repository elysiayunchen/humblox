/**
 * 底噪治理：录音进模型之前，先把「不是人声」的那部分修掉。
 *
 * 为什么需要这一层：Basic Pitch 判的是「这一段里有没有一个可信的音高」，
 * 它不知道什么是风扇、空调、电流声。房间里只要有一点持续的低频轰鸣或
 * 高频嘶声，模型就会把它当成音符吐出来——听起来就是「我明明没唱，它自己
 * 蹦出来几个音」。2026-12-03 用真实录音核对过：一段 8.9 秒的哼唱里，
 * 环境底噪约 −37 dBFS，整段只有 6 dB 动态范围，吐出来的 m41/m42 与
 * m69/m70 短音基本都对应底层噪声，而不是人声。
 *
 * 治理分三步，顺序不能换：
 * 1. 去直流 + 高通（40 Hz 以下的手持震动、桌面传导、电流低频全部砍掉）。
 *    人声最低音 C2 是 65 Hz，40 Hz 处只掉 3 dB，65 Hz 只掉约 0.6 dB，
 *    对旋律没有代价。
 * 2. 分帧估底噪：取每帧 RMS 的 10 分位当底噪，95 分位当人声电平。
 *    分位数比平均值稳——哼唱只占整段的一小半，平均值会被哼唱拉高。
 * 3. 频谱抑制：对每个频点估一个「一直在响」的噪声功率，从每帧里减掉。
 *    这里用功率谱减法而不是硬门限：硬门限会把安静的哼唱尾巴一起切掉，
 *    减法只削掉「持续存在」的那一部分，音符的起音和衰减都留着。
 *
 * 三条自我约束（都源于 P5「原声永存」与 P1「耳朵是裁判」）：
 * - 只处理送进模型的那一份拷贝，工程里存的原始录音一动不动。
 * - 干净的录音（信噪比 ≥ 25 dB）完全不做频谱处理，免得把好东西弄脏。
 * - 单个频点最多压到 −12 dB，不做「清零」。压太狠会削出细节丢失，
 *   也会让模型听不出气声里的音头。
 *
 * 这里是纯函数区：不碰 window / AudioContext / DOM，输入相同则输出相同。
 */
import type { RawNote } from './types'

/** 底噪画像。界面用它决定要不要提醒用户「环境太吵」。 */
export interface NoiseProfile {
  /** 底噪电平，dBFS（分帧 RMS 的 10 分位） */
  floorDb: number
  /** 人声电平，dBFS（分帧 RMS 的 95 分位） */
  signalDb: number
  /** 信噪比，dB。小于 8 时基本可以断定环境太吵 */
  snrDb: number
  /** 是否真的做了频谱抑制 */
  denoised: boolean
}

export interface DenoiseOptions {
  /** 高通截止频率，Hz。40 以下不属于任何人声 */
  highPassHz?: number
  /**
   * 减多少：噪声估计乘这个数再减。1.0 只减估计值，1.5 以上会开始削人声的尾音。
   * 取 1.2，宁可少减一点。
   */
  overSubtraction?: number
  /** 每个频点最多压到原幅度的这个比例。0.25 约等于 −12 dB */
  floorGain?: number
  /** 信噪比高于这个值就不做频谱处理，直接放行 */
  bypassSnrDb?: number
}

export const DEFAULT_DENOISE: Required<DenoiseOptions> = {
  highPassHz: 40,
  overSubtraction: 1.2,
  floorGain: 0.25,
  bypassSnrDb: 25,
}

/**
 * 判定「环境太吵」的信噪比，dB。
 * 8 dB 这个数是拿真实录音定的：2026-12-03 那次 8.9 秒的录音信噪比只有 5.4 dB，
 * 整段几乎没有停顿，模型吐出来的一堆低音其实是底噪；而 2026-12-01 那次
 * 能用的录音是 31.9 dB。中间这一档（8–25 dB）降噪还能救，低于 8 dB 只剩
 * 「让人靠近麦克风」这一条路。界面与落盘统计都引用这个常量，不许另写数字。
 */
export const NOISY_SNR_DB = 8

/** 分帧时一帧多长，毫秒。20ms 是音高分析里的通用值，至少盖住一个 50 Hz 周期 */
const FRAME_MS = 20

/**
 * 判定为「机器音」（电源啸叫、电机、风扇定频声）的频点压到原幅度的这个比例。
 * 0.03 约等于 −30 dB：听不见了，也不会在时域上留下硬切的边缘。
 */
const TONE_FLOOR_GAIN = 0.03

/* ------------------------------------------------------------------ */
/* 基础信号处理                                                        */
/* ------------------------------------------------------------------ */

/** 减掉直流分量。有些声卡会给整段音频加一个固定偏置，不去掉会让底噪估计偏高。 */
export function removeDcOffset(samples: Float32Array): Float32Array {
  const out = new Float32Array(samples.length)
  if (samples.length === 0) return out
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] ?? 0
  const mean = sum / samples.length
  for (let i = 0; i < samples.length; i += 1) out[i] = (samples[i] ?? 0) - mean
  return out
}

/**
 * 二阶高通（RBJ 双二阶，Q = 0.707，即巴特沃斯响应）。
 * 只为了砍掉 40 Hz 以下的东西，通带内相位与幅度都尽量别动。
 */
export function highPass(
  samples: Float32Array,
  sampleRate: number,
  cutoffHz = DEFAULT_DENOISE.highPassHz,
): Float32Array {
  const out = new Float32Array(samples.length)
  if (samples.length === 0 || sampleRate <= 0) {
    out.set(samples)
    return out
  }
  const omega = (2 * Math.PI * Math.min(cutoffHz, sampleRate / 4)) / sampleRate
  const cos = Math.cos(omega)
  const alpha = Math.sin(omega) / (2 * Math.SQRT1_2)
  const a0 = 1 + alpha
  const b0 = (1 + cos) / 2 / a0
  const b1 = (-(1 + cos)) / a0
  const b2 = (1 + cos) / 2 / a0
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0

  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < samples.length; i += 1) {
    const x0 = samples[i] ?? 0
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    out[i] = y0
    x2 = x1
    x1 = x0
    y2 = y1
    y1 = y0
  }
  return out
}

/** 一帧的 RMS 换成 dBFS。全零帧给 −120，避免出现 −Infinity 污染分位数。 */
function frameLevelDb(samples: Float32Array, start: number, length: number): number {
  let sum = 0
  for (let i = start; i < start + length && i < samples.length; i += 1) {
    const value = samples[i] ?? 0
    sum += value * value
  }
  const rms = Math.sqrt(sum / Math.max(length, 1))
  return rms <= 1e-6 ? -120 : 20 * Math.log10(rms)
}

function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return -120
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * ratio)))
  return sorted[index] ?? -120
}

/**
 * 估底噪与人声电平。
 *
 * 10 分位取底噪：哼唱再怎么连续，一段 3 秒以上的录音里也总有换气与停顿，
 * 10% 的帧足够落在这些缝里。95 分位取人声：避开个别爆音帧。
 */
export function measureNoise(
  samples: Float32Array,
  sampleRate: number,
): { floorDb: number; signalDb: number; snrDb: number } {
  const frame = Math.max(Math.round((sampleRate * FRAME_MS) / 1000), 32)
  const levels: number[] = []
  for (let start = 0; start + frame <= samples.length; start += frame) {
    levels.push(frameLevelDb(samples, start, frame))
  }
  if (levels.length === 0) {
    const only = frameLevelDb(samples, 0, samples.length)
    return { floorDb: only, signalDb: only, snrDb: 0 }
  }
  const floorDb = percentile(levels, 0.1)
  const signalDb = percentile(levels, 0.95)
  return { floorDb, signalDb, snrDb: Math.max(0, signalDb - floorDb) }
}

/* ------------------------------------------------------------------ */
/* 频谱抑制                                                            */
/* ------------------------------------------------------------------ */

/**
 * 窗长按采样率换算成约 46 ms：22050 Hz 下是 1024 点（频率分辨率 21.5 Hz），
 * 44100 Hz 下自动升到 2048 点，保证两种采样率的分析精度一致。
 * 46 ms 足够分开相邻半音（低音区 C2 与 C#2 相差 4 Hz），又不会把起音抹平。
 */
const WINDOW_MS = 46

function pickFftSize(sampleRate: number): number {
  const wanted = Math.round((sampleRate * WINDOW_MS) / 1000)
  let size = 256
  while (size < wanted) size *= 2
  return size
}

/**
 * 原地基 2 FFT。inverse 时做共轭旋转并除以 N。
 * 只在模块内部用，所以不做输入长度检查——窗长是常量。
 */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i] ?? 0
      re[i] = re[j] ?? 0
      re[j] = tr
      const ti = im[i] ?? 0
      im[i] = im[j] ?? 0
      im[j] = ti
    }
  }

  const sign = inverse ? 1 : -1
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (sign * 2 * Math.PI) / len
    const wRe = Math.cos(angle)
    const wIm = Math.sin(angle)
    const half = len >> 1
    for (let start = 0; start < n; start += len) {
      let curRe = 1
      let curIm = 0
      for (let k = 0; k < half; k += 1) {
        const evenRe = re[start + k] ?? 0
        const evenIm = im[start + k] ?? 0
        const oddRe = re[start + k + half] ?? 0
        const oddIm = im[start + k + half] ?? 0
        const tRe = oddRe * curRe - oddIm * curIm
        const tIm = oddRe * curIm + oddIm * curRe
        re[start + k] = evenRe + tRe
        im[start + k] = evenIm + tIm
        re[start + k + half] = evenRe - tRe
        im[start + k + half] = evenIm - tIm
        const nextRe = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = nextRe
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] = (re[i] ?? 0) / n
      im[i] = (im[i] ?? 0) / n
    }
  }
}

function hannAt(index: number, size: number): number {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size)
}

/**
 * 频域降噪。
 *
 * 步骤：分帧加窗 → FFT → 估每个频点「一直存在」的功率（帧间 15 分位）→
 * 每帧每频点按「(本帧功率 − 噪声估计) / 本帧功率」算增益 → 增益在频率上
 * 三邻点平均、时间上一阶平滑 → 反变换、重叠相加。
 *
 * 为什么要帧间 15 分位而不是平均值：平均值把哼唱也算进噪声里，减完会让人声
 * 发闷；分位数只描述「安静时刻长什么样」，正好是噪声的定义。
 */
export function spectralDenoise(
  samples: Float32Array,
  sampleRate: number,
  options: DenoiseOptions = {},
): Float32Array {
  const { overSubtraction, floorGain } = { ...DEFAULT_DENOISE, ...options }
  const length = samples.length
  const out = new Float32Array(length)
  if (length === 0) return out

  const fftSize = pickFftSize(sampleRate)
  const hop = fftSize / 4
  if (length < fftSize) {
    out.set(samples)
    return out
  }

  const bins = fftSize / 2 + 1
  const window = new Float64Array(fftSize)
  for (let i = 0; i < fftSize; i += 1) window[i] = hannAt(i, fftSize)

  /*
   * 前后各垫一个窗长的零再做 STFT。
   *
   * 不垫的话，最前面和最后面的几个样本只被一帧覆盖，而汉宁窗在端点处是 0，
   * 重叠相加的归一化除数是 1e-8 量级——实测首 5 个样本会被放大成 3.2 的尖峰，
   * 直接削爆。垫零之后每个真实样本都落在 1.5 这个稳定增益上。
   */
  const pad = fftSize
  const padded = new Float32Array(length + pad * 2 + fftSize)
  padded.set(samples, pad)
  const paddedFrames = Math.floor((padded.length - fftSize) / hop) + 1

  // 先把整段的功率谱算出来：噪声估计需要看遍所有帧
  const powers: Float64Array[] = []
  const spectraRe: Float64Array[] = []
  const spectraIm: Float64Array[] = []
  for (let f = 0; f < paddedFrames; f += 1) {
    const start = f * hop
    const re = new Float64Array(fftSize)
    const im = new Float64Array(fftSize)
    for (let i = 0; i < fftSize; i += 1) {
      re[i] = (padded[start + i] ?? 0) * (window[i] ?? 0)
    }
    fft(re, im, false)
    const power = new Float64Array(bins)
    for (let b = 0; b < bins; b += 1) {
      power[b] = (re[b] ?? 0) ** 2 + (im[b] ?? 0) ** 2
    }
    powers.push(power)
    spectraRe.push(re)
    spectraIm.push(im)
  }

  /*
   * 噪声功率：先挑「整帧最安静」的那 15% 帧，再把这些帧的逐频点功率求平均。
   *
   * 不逐频点取分位数的原因：单个频点的噪声功率服从指数分布，15 分位只有
   * 均值的约 16%，直接拿它当噪声会少减一大半（实测纯噪声只压掉 3 dB）。
   * 先按整帧能量挑安静帧、再在频点上平均，指数分布的长尾就被平均掉了。
   */
  const frameEnergy: number[] = []
  for (let f = 0; f < paddedFrames; f += 1) {
    let sum = 0
    const power = powers[f]
    if (power !== undefined) for (let b = 0; b < bins; b += 1) sum += power[b] ?? 0
    frameEnergy.push(sum)
  }
  const quietLimit = percentile(frameEnergy, 0.15)
  const quietFrames: number[] = []
  for (let f = 0; f < paddedFrames; f += 1) {
    if ((frameEnergy[f] ?? 0) <= quietLimit) quietFrames.push(f)
  }
  // 一帧都没有（极端短的输入）时退化成「整段都算噪声」，让后面的增益落到下限
  if (quietFrames.length === 0) for (let f = 0; f < paddedFrames; f += 1) quietFrames.push(f)

  const noise = new Float64Array(bins)
  for (const f of quietFrames) {
    const power = powers[f]
    if (power === undefined) continue
    for (let b = 0; b < bins; b += 1) noise[b] = (noise[b] ?? 0) + (power[b] ?? 0)
  }
  for (let b = 0; b < bins; b += 1) noise[b] = (noise[b] ?? 0) / quietFrames.length

  /*
   * 机器音（电源啸叫、电机、风扇定频声）识别。
   *
   * 为什么单独拎出来：分位数估出来的「噪声」对稳定音是失效的——一根 220 Hz 的
   * 啸叫在每一帧里都在，连安静帧里也在，于是它被当成「底噪」原样保留，减完还剩
   * −12 dB，模型照样把它认成 A3。
   *
   * 判据三条，全部来自「人声做不到」：
   * 1. 几乎每一帧都在响（占空比 ≥ 0.85）——人是唱一句、停一下；
   * 2. 音高一动不动（帧间频偏的标准差 < 0.6 Hz）——真人唱长音也有颤音与抖动；
   * 3. 明显高出周围（高于邻域中位数的 4 倍）——避免把底噪的起伏当成尖峰。
   * 三条同时成立才当成机器音，把这条谱线压到 −30 dB。
   *
   * 试过、放弃的做法：靠「有没有泛音」判断。旋律里唱到某个音的八度时，那个
   * 频点上确实有能量，静态看就是「有泛音」；改用占空比去修，又会被白噪声的
   * 单点占空比（0.61）骗过去。音高稳不稳这条最省事，也最贴近物理事实。
   */
  const meanPower = new Float64Array(bins)
  for (let f = 0; f < paddedFrames; f += 1) {
    const power = powers[f]
    if (power === undefined) continue
    for (let b = 0; b < bins; b += 1) {
      meanPower[b] = (meanPower[b] ?? 0) + (power[b] ?? 0) / paddedFrames
    }
  }

  const occupancy = new Float64Array(bins)
  for (let f = 0; f < paddedFrames; f += 1) {
    const power = powers[f]
    if (power === undefined) continue
    for (let b = 0; b < bins; b += 1) {
      if ((power[b] ?? 0) > 0.5 * (meanPower[b] ?? 0)) {
        occupancy[b] = (occupancy[b] ?? 0) + 1 / paddedFrames
      }
    }
  }

  const localMedian = (target: Float64Array, at: number, radius: number): number => {
    const values: number[] = []
    for (let b = Math.max(0, at - radius); b <= Math.min(bins - 1, at + radius); b += 1) {
      if (b !== at) values.push(target[b] ?? 0)
    }
    return Math.max(percentile(values, 0.5), 1e-12)
  }

  /**
   * 某个频点的音高漂移，单位 Hz（帧间频偏的标准差）。
   *
   * 用相位差分算：相邻两帧同一个频点的相位差，减去「频率正好落在这个频点上」
   * 应有的推进量，剩下的就是频偏。音高不动的机器音，这个值接近 0；
   * 人声哪怕唱得很稳，也有几赫兹的颤音与抖动。
   */
  const pitchDriftHz = (bin: number): number => {
    const threshold = 0.5 * (meanPower[bin] ?? 0)
    const expected = (2 * Math.PI * bin * hop) / fftSize
    const deviations: number[] = []
    for (let f = 1; f < paddedFrames; f += 1) {
      if ((powers[f - 1]?.[bin] ?? 0) < threshold || (powers[f]?.[bin] ?? 0) < threshold) continue
      const prevRe = spectraRe[f - 1]?.[bin] ?? 0
      const prevIm = spectraIm[f - 1]?.[bin] ?? 0
      const re = spectraRe[f]?.[bin] ?? 0
      const im = spectraIm[f]?.[bin] ?? 0
      let delta = Math.atan2(im, re) - Math.atan2(prevIm, prevRe) - expected
      delta = Math.atan2(Math.sin(delta), Math.cos(delta))
      deviations.push((delta * sampleRate) / (2 * Math.PI * hop))
    }
    if (deviations.length < 4) return Number.POSITIVE_INFINITY
    const mean = deviations.reduce((sum, value) => sum + value, 0) / deviations.length
    const variance =
      deviations.reduce((sum, value) => sum + (value - mean) ** 2, 0) / deviations.length
    return Math.sqrt(variance)
  }

  const toneLike = new Uint8Array(bins)
  // 从 bin 2（约 43 Hz）起：50/60 Hz 工频、桌面低频传导都在这一段；
  // bin 0/1 是直流与次声，交给高通处理，不在谱上判断。
  for (let b = 2; b < bins - 1; b += 1) {
    if ((occupancy[b] ?? 0) < 0.85) continue
    const here = meanPower[b] ?? 0
    if (here < 1e-7) continue
    if (here <= (meanPower[b - 1] ?? 0) || here < (meanPower[b + 1] ?? 0)) continue
    if (here < 4 * localMedian(meanPower, b, 6)) continue
    if (pitchDriftHz(b) >= 0.6) continue
    toneLike[b] = 1
  }

  // 主瓣会横跨相邻一两个频点，一起压掉，否则残留仍然能被认成音
  const toneMask = new Uint8Array(bins)
  for (let b = 0; b < bins; b += 1) {
    if (toneLike[b] === 1) {
      for (let k = Math.max(0, b - 1); k <= Math.min(bins - 1, b + 1); k += 1) toneMask[k] = 1
    }
  }

  const gains = new Float64Array(bins)
  let previous = new Float64Array(bins).fill(1)
  const paddedOut = new Float64Array(padded.length)
  const norm = new Float64Array(padded.length)

  for (let f = 0; f < paddedFrames; f += 1) {
    const start = f * hop
    const power = powers[f]
    if (power === undefined) continue

    // 逐频点增益
    for (let b = 0; b < bins; b += 1) {
      const p = power[b] ?? 0
      const n = noise[b] ?? 0
      const gain = p <= 1e-12 ? floorGain : 1 - (overSubtraction * n) / p
      gains[b] = Math.min(1, Math.max(floorGain, gain))
    }

    // 频率方向三邻点平均：孤立的单点衰减会听成「鸟叫」
    const smoothed = new Float64Array(bins)
    for (let b = 0; b < bins; b += 1) {
      const left = gains[Math.max(0, b - 1)] ?? 1
      const right = gains[Math.min(bins - 1, b + 1)] ?? 1
      smoothed[b] = (left + 2 * (gains[b] ?? 1) + right) / 4
    }

    // 时间方向一阶平滑：增益回升要慢，避免底噪一抖就冒出颗粒
    const applied = new Float64Array(bins)
    for (let b = 0; b < bins; b += 1) {
      const target = smoothed[b] ?? 1
      const prev = previous[b] ?? 1
      applied[b] = target < prev ? target : prev + 0.5 * (target - prev)
    }

    // 机器音不受平滑影响，直接按掩码压到底
    for (let b = 0; b < bins; b += 1) {
      if (toneMask[b] === 1) applied[b] = TONE_FLOOR_GAIN
    }
    previous = applied

    const re = spectraRe[f]
    const im = spectraIm[f]
    if (re === undefined || im === undefined) continue
    for (let b = 0; b <= fftSize / 2; b += 1) {
      const g = applied[b] ?? 1
      re[b] = (re[b] ?? 0) * g
      im[b] = (im[b] ?? 0) * g
      if (b > 0 && b < fftSize / 2) {
        re[fftSize - b] = (re[fftSize - b] ?? 0) * g
        im[fftSize - b] = (im[fftSize - b] ?? 0) * g
      }
    }

    fft(re, im, true)

    for (let i = 0; i < fftSize; i += 1) {
      const w = window[i] ?? 0
      const index = start + i
      if (index >= paddedOut.length) break
      paddedOut[index] = (paddedOut[index] ?? 0) + (re[i] ?? 0) * w
      norm[index] = (norm[index] ?? 0) + w * w
    }
  }

  // 重叠相加的归一化：除以窗函数的平方和，逐样本的增益就回到 1；再切掉垫的零
  for (let i = 0; i < length; i += 1) {
    const index = pad + i
    const weight = norm[index] ?? 0
    out[i] = weight > 1e-6 ? (paddedOut[index] ?? 0) / weight : (samples[i] ?? 0)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 对外入口                                                            */
/* ------------------------------------------------------------------ */

export interface ConditionedAudio {
  /** 送进模型的音频。原数组没有被改动 */
  samples: Float32Array
  noise: NoiseProfile
}

/**
 * 转谱前的整条信号治理。返回新数组，入参原封不动（P5：原声永存）。
 *
 * 干净录音只过去直流与高通，不做频谱处理——「现在还行」的那部分不能被动坏。
 */
export function conditionForTranscription(
  samples: Float32Array,
  sampleRate: number,
  options: DenoiseOptions = {},
): ConditionedAudio {
  const { bypassSnrDb, ...rest } = { ...DEFAULT_DENOISE, ...options }

  const cleaned = highPass(removeDcOffset(samples), sampleRate, rest.highPassHz)
  const measured = measureNoise(cleaned, sampleRate)

  if (measured.snrDb >= bypassSnrDb) {
    return { samples: cleaned, noise: { ...measured, denoised: false } }
  }

  const denoised = spectralDenoise(cleaned, sampleRate, rest)
  return { samples: denoised, noise: { ...measured, denoised: true } }
}

/**
 * 复核音符：它所在的时间、所在的频率上，真的还有声音吗。
 *
 * 为什么还要这一道：降噪把底噪和机器音压下去之后，模型偶尔还是会「顺着旋律
 * 编」出一个音——实测在 A4 中间多吐了一个 90ms 的 A3（220 Hz）。这类音在
 * 处理过的音频里，那个频点上什么都没有，只剩底噪。所以拿处理后的音频回来
 * 量一遍：音符所在频段的电平如果没比底噪高出 6 dB，就不是人唱的，删掉。
 *
 * 量的时候要避开音头与音尾：起音那一下正则变换会把能量摊到很宽的频带上，
 * 量出来的电平不可信。只取中间那 50%。
 *
 * 还有一条更粗但更管用的：吵的录音里，模型自己给的力度低到 0.5 以下的音
 * 一律不要。模型把鬼音报成 0.3 左右，真人唱的旋律是 0.8 上下——这条界线
 * 在实测里分得很开。代价是「房间里很吵、又唱得很轻」的那几句会被丢掉，
 * 但那几句本来也听不清；先保「不冒出没唱过的音」（P2），再谈召回。
 *
 * 低音区是这条线的例外：哼唱的低音本来就轻，真旋律的力度实测落在
 * 0.34~0.49，用 0.5 会把整段低音一起删掉（2026-12-06 用 161 条真人录音
 * 对照 pyin 核出来的，见 D-016）。所以给 MIDI 52（E3）及以下单独一档下限。
 */
export function pruneNotesBelowNoise(
  notes: readonly RawNote[],
  samples: Float32Array,
  sampleRate: number,
  floorDb: number,
  options: {
    marginDb?: number
    minAmplitude?: number
    /** 低音区（midi <= lowMidiMax）单独用的力度下限；不填就沿用 minAmplitude */
    lowMinAmplitude?: number
    lowMidiMax?: number
  } = {},
): RawNote[] {
  const marginDb = options.marginDb ?? 6
  const limit = floorDb + marginDb
  const lowMidiMax = options.lowMidiMax ?? 52

  return notes.filter((note) => {
    const minAmplitude =
      note.midi <= lowMidiMax && options.lowMinAmplitude !== undefined
        ? options.lowMinAmplitude
        : options.minAmplitude
    if (minAmplitude !== undefined && note.amplitude < minAmplitude) return false

    const f0 = 440 * 2 ** ((note.midi - 69) / 12)
    if (f0 <= 0 || f0 >= sampleRate / 2) return true

    // 中间 50%，最长取 0.25 秒：够量出电平，又不会把相邻音拖进来
    const span = Math.min(Math.max(note.durSeconds, 0.04) * 0.5, 0.25)
    const center = note.startSeconds + Math.max(note.durSeconds, 0.04) / 2
    const start = Math.max(0, Math.round((center - span / 2) * sampleRate))
    const end = Math.min(samples.length, Math.round((center + span / 2) * sampleRate))
    if (end - start < 64) return true

    // 三个探测频率：正中、上下各 1.5%，容忍走音与颤音
    let best = Number.NEGATIVE_INFINITY
    for (const ratio of [1, 0.985, 1.015]) {
      best = Math.max(best, toneRmsDb(samples, start, end, f0 * ratio, sampleRate))
    }
    return best >= limit
  })
}


/**
 * 哼唱输入的最低音，E1（41 Hz，MIDI 28）。
 *
 * 低于这个音高的只可能是录音起手那一下的低频冲击：2026-12-01 到 12-02 的
 * 117 条空录里，Basic Pitch 每条都回了一个 MIDI 22（29 Hz）——人根本唱不到
 * 29 Hz。这不是「低音识别不了」，是模型把起手爆音当成了最低音。
 */
export const MIN_VOCAL_MIDI = 28

/** 丢掉人声范围以下的音符。任何输入路径都该先过这一道。 */
export function dropUnsingableNotes(notes: readonly RawNote[]): RawNote[] {
  return notes.filter((note) => note.midi >= MIN_VOCAL_MIDI)
}


/** 一段音频里某个频率的正弦分量电平，dBFS（按 RMS 折算，与 measureNoise 同一把尺子）。 */
function toneRmsDb(
  samples: Float32Array,
  start: number,
  end: number,
  hz: number,
  sampleRate: number,
): number {
  let re = 0
  let im = 0
  for (let i = start; i < end; i += 1) {
    const phase = (2 * Math.PI * hz * (i - start)) / sampleRate
    const value = samples[i] ?? 0
    re += value * Math.cos(phase)
    im += value * Math.sin(phase)
  }
  const count = Math.max(end - start, 1)
  const amplitude = (2 * Math.sqrt(re * re + im * im)) / count
  const rms = amplitude / Math.SQRT2
  return rms <= 1e-7 ? -140 : 20 * Math.log10(rms)
}
