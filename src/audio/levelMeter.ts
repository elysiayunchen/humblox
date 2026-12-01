/**
 * 录音电平表。
 *
 * 只做一件事：把「麦克风到底有没有收到声音」变成肉眼可见的数字。
 * 对着麦唱却没录到，八成是设备选错了、系统静音了、或者被别的程序占着——
 * 只看「识别出 0 个音符」是推不出来的，但电平条一直是 0 就一眼明白。
 *
 * 用峰值而不是平均值：哼唱是断续的，平均会把短促的音抹平。
 */

export interface LevelMeter {
  /** 当前峰值电平，0 到 1 */
  read: () => number
  /** 关掉音频上下文并停止采样 */
  stop: () => void
}

export function createLevelMeter(stream: MediaStream): LevelMeter {
  const ctx = new AudioContext()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 2048
  analyser.smoothingTimeConstant = 0
  source.connect(analyser)

  const buffer = new Float32Array(analyser.fftSize)
  let latest = 0
  let raf = 0

  const tick = (): void => {
    analyser.getFloatTimeDomainData(buffer)
    let peak = 0
    for (let i = 0; i < buffer.length; i += 1) {
      const value = Math.abs(buffer[i] ?? 0)
      if (value > peak) peak = value
    }
    latest = peak
    raf = requestAnimationFrame(tick)
  }
  tick()

  return {
    read: () => latest,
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
