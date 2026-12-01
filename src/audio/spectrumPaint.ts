/**
 * 把频域数据画成频谱柱。
 *
 * 频率轴用对数：人声的基频挤在 100–500 Hz，线性轴下这一段会被压成左边几根柱子，
 * 看不出东西。对数之后低频占的宽度更大，哼唱的能量分布才看得清。
 */
import { SPECTRUM_BARS, SPECTRUM_MAX_HZ, SPECTRUM_MIN_HZ, type AudioMonitor } from './audioMonitor'

export function paintSpectrum(canvas: HTMLCanvasElement, monitor: AudioMonitor): void {
  const context = canvas.getContext('2d')
  if (context === null) return

  const cssWidth = canvas.clientWidth
  const cssHeight = canvas.clientHeight
  if (cssWidth === 0 || cssHeight === 0) return

  const dpr = window.devicePixelRatio || 1
  const targetWidth = Math.round(cssWidth * dpr)
  const targetHeight = Math.round(cssHeight * dpr)
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth
    canvas.height = targetHeight
  }

  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.clearRect(0, 0, cssWidth, cssHeight)

  const styles = getComputedStyle(canvas)
  const accent = styles.getPropertyValue('--accent').trim() || '#d4698a'

  const gap = 2
  const barWidth = Math.max((cssWidth - gap * (SPECTRUM_BARS - 1)) / SPECTRUM_BARS, 1)
  const nyquist = monitor.sampleRate / 2
  const binCount = monitor.frequency.length
  const ratio = SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ

  context.fillStyle = accent
  for (let index = 0; index < SPECTRUM_BARS; index += 1) {
    const lowHz = SPECTRUM_MIN_HZ * ratio ** (index / SPECTRUM_BARS)
    const highHz = SPECTRUM_MIN_HZ * ratio ** ((index + 1) / SPECTRUM_BARS)
    const lowBin = Math.floor((lowHz / nyquist) * binCount)
    const highBin = Math.max(Math.ceil((highHz / nyquist) * binCount), lowBin + 1)

    let sum = 0
    let count = 0
    for (let bin = lowBin; bin < highBin && bin < binCount; bin += 1) {
      sum += monitor.frequency[bin] ?? 0
      count += 1
    }

    const level = count > 0 ? sum / count / 255 : 0
    const height = Math.max(level * cssHeight, 1.5)
    context.globalAlpha = 0.32 + level * 0.68
    context.fillRect(index * (barWidth + gap), cssHeight - height, barWidth, height)
  }
  context.globalAlpha = 1
}
