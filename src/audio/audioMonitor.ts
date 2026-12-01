/**
 * 录音监看器：频谱、波形、电平、实时音高。
 *
 * 电平条只能回答「有没有声音」，频谱能回答「声音在哪个高度」——对哼唱工具来说
 * 后者才有信息量。音高用 pitchy 的 YIN 现算，顺带提前验证它在浏览器里的表现
 * （M1 的实时音高线、M3 的逐音复核都靠它）。
 *
 * 数据全部复用同一批 TypedArray，每帧只覆盖不新建，避免 GC 抖动。
 */
import { PitchDetector } from 'pitchy'

export interface AudioMonitor {
  /** 频域数据，0–255，长度等于 fftSize / 2 */
  frequency: Uint8Array
  /** 时域波形，−1 到 1 */
  waveform: Float32Array
  /** 当前峰值电平，0 到 1 */
  peak: () => number
  /** 当前音高。检测不出可信音高时返回 null */
  pitch: () => { hz: number; clarity: number } | null
  /** AudioContext 的采样率，频谱换算要用 */
  sampleRate: number
  stop: () => void
}

const FFT_SIZE = 2048
/** 音高检测节流，毫秒。YIN 每帧都算太浪费，80ms 已经跟得上哼唱 */
const PITCH_INTERVAL_MS = 80
const MIN_HZ = 60
const MAX_HZ = 1200
const MIN_CLARITY = 0.86

export function createAudioMonitor(stream: MediaStream): AudioMonitor {
  const ctx = new AudioContext()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = FFT_SIZE
  // 频谱稍微平滑一点，柱子的跳动不会那么神经质
  analyser.smoothingTimeConstant = 0.62
  source.connect(analyser)

  const frequency = new Uint8Array(analyser.frequencyBinCount)
  const waveform = new Float32Array(FFT_SIZE)
  const detector = PitchDetector.forFloat32Array(FFT_SIZE)

  let peakValue = 0
  let currentPitch: { hz: number; clarity: number } | null = null
  let lastPitchAt = 0
  let raf = 0

  const tick = (): void => {
    analyser.getByteFrequencyData(frequency)
    analyser.getFloatTimeDomainData(waveform)

    let peak = 0
    for (let i = 0; i < waveform.length; i += 1) {
      const value = Math.abs(waveform[i] ?? 0)
      if (value > peak) peak = value
    }
    peakValue = peak

    const now = performance.now()
    if (now - lastPitchAt >= PITCH_INTERVAL_MS) {
      lastPitchAt = now
      const [hz, clarity] = detector.findPitch(waveform, ctx.sampleRate)
      currentPitch =
        clarity >= MIN_CLARITY && hz >= MIN_HZ && hz <= MAX_HZ ? { hz, clarity } : null
    }

    raf = requestAnimationFrame(tick)
  }
  tick()

  return {
    frequency,
    waveform,
    peak: () => peakValue,
    pitch: () => currentPitch,
    sampleRate: ctx.sampleRate,
    stop: () => {
      cancelAnimationFrame(raf)
      source.disconnect()
      void ctx.close()
    },
  }
}

/** 把 0–1 的峰值换成大致分贝。静音返回 -Infinity。 */
export function peakToDb(peak: number): number {
  if (peak <= 0) return Number.NEGATIVE_INFINITY
  return 20 * Math.log10(peak)
}

/** 频谱可视化参数。低频给更多柱子，人声区才能看清。 */
export const SPECTRUM_MIN_HZ = 60
export const SPECTRUM_MAX_HZ = 4000
export const SPECTRUM_BARS = 48
