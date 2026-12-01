/**
 * WAV 编码。
 *
 * 只做一件事：把 -1..1 的浮点样本写成 16 位 PCM 的 WAV 文件。
 * 单声道、44.1 kHz——soundfont 的采样本来就是单声道，
 * 转成立体声只是把体积翻倍，不会多出任何信息。
 *
 * 这是为什么不用现成的库：格式简单到几十行就能写完，
 * 自己写能保证字节对齐和长度字段一定对，也不多一个依赖。
 */

/** 每个采样 2 字节（16 位） */
const BYTES_PER_SAMPLE = 2
const HEADER_BYTES = 44

/** 把浮点样本夹到 -1..1 再映射到 16 位有符号整数 */
export function floatToInt16(value: number): number {
  const clamped = value < -1 ? -1 : value > 1 ? 1 : value
  // 乘 32767 而不是 32768：32768 会在 -1 处溢出成 -32768 的对称点，听感是爆音
  return Math.round(clamped * 32767)
}

/**
 * 编码成 WAV。
 *
 * @param samples 单声道样本，范围 -1..1
 * @param sampleRate 采样率，例如 44100
 */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataBytes = samples.length * BYTES_PER_SAMPLE
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  // RIFF 头
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')

  // fmt 块：PCM、单声道、16 位
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 1 * BYTES_PER_SAMPLE, true)
  view.setUint16(32, 1 * BYTES_PER_SAMPLE, true)
  view.setUint16(34, 16, true)

  // data 块
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = HEADER_BYTES
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(offset, floatToInt16(samples[i] ?? 0), true)
    offset += BYTES_PER_SAMPLE
  }

  return buffer
}

/** 解析 WAV 头，测试和排查用。 */
export interface WavInfo {
  channels: number
  sampleRate: number
  bitsPerSample: number
  /** 样本数（每声道） */
  frames: number
  /** 音频数据字节数 */
  dataBytes: number
}

export function readWavHeader(buffer: ArrayBuffer): WavInfo | null {
  if (buffer.byteLength < HEADER_BYTES) return null
  const view = new DataView(buffer)
  const tag = (offset: number): string =>
    String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    )
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null

  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bitsPerSample = view.getUint16(34, true)
  const dataBytes = view.getUint32(40, true)
  const blockAlign = view.getUint16(32, true)
  const frames = blockAlign > 0 ? dataBytes / blockAlign : 0

  return { channels, sampleRate, bitsPerSample, frames, dataBytes }
}
