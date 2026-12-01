import { describe, expect, it } from 'vitest'
import { encodeWav, floatToInt16, readWavHeader } from '@core/wav'

describe('浮点转 16 位整数', () => {
  it('满量程映射到正负最大值', () => {
    expect(floatToInt16(1)).toBe(32767)
    expect(floatToInt16(-1)).toBe(-32767)
  })

  it('超出范围会夹住，不会溢出成反相爆音', () => {
    // 乘 32768 的写法会让 -1 变成 -32768，和 +1 不对称，听起来是咔的一声
    expect(floatToInt16(5)).toBe(32767)
    expect(floatToInt16(-5)).toBe(-32767)
  })

  it('静音就是 0', () => {
    expect(floatToInt16(0)).toBe(0)
  })
})

describe('WAV 编码', () => {
  it('头部的四个块标记都在正确位置', () => {
    const samples = new Float32Array(100)
    const buffer = encodeWav(samples, 44100)
    const view = new DataView(buffer)
    const tag = (offset: number): string =>
      String.fromCharCode(
        view.getUint8(offset),
        view.getUint8(offset + 1),
        view.getUint8(offset + 2),
        view.getUint8(offset + 3),
      )
    expect(tag(0)).toBe('RIFF')
    expect(tag(8)).toBe('WAVE')
    expect(tag(12)).toBe('fmt ')
    expect(tag(36)).toBe('data')
  })

  it('参数写的是单声道 16 位', () => {
    const buffer = encodeWav(new Float32Array(10), 44100)
    const info = readWavHeader(buffer)
    expect(info).not.toBeNull()
    expect(info?.channels).toBe(1)
    expect(info?.bitsPerSample).toBe(16)
    expect(info?.sampleRate).toBe(44100)
  })

  it('总长度等于 44 字节头加每个采样 2 字节', () => {
    const frames = 1234
    const buffer = encodeWav(new Float32Array(frames), 44100)
    expect(buffer.byteLength).toBe(44 + frames * 2)
    expect(readWavHeader(buffer)?.frames).toBe(frames)
  })

  it('RIFF 长度字段等于文件长度减 8', () => {
    const buffer = encodeWav(new Float32Array(500), 48000)
    const view = new DataView(buffer)
    expect(view.getUint32(4, true)).toBe(buffer.byteLength - 8)
  })

  it('样本值能原样读回来（量化误差在 1 个最低位内）', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1])
    const buffer = encodeWav(samples, 44100)
    const view = new DataView(buffer)
    const read = (index: number): number => view.getInt16(44 + index * 2, true)
    expect(read(0)).toBe(0)
    expect(Math.abs(read(1) - 16384)).toBeLessThanOrEqual(1)
    expect(Math.abs(read(2) + 16384)).toBeLessThanOrEqual(1)
    expect(read(3)).toBe(32767)
    expect(read(4)).toBe(-32767)
  })

  it('空音频也能生成合法文件', () => {
    const buffer = encodeWav(new Float32Array(0), 44100)
    expect(buffer.byteLength).toBe(44)
    expect(readWavHeader(buffer)?.dataBytes).toBe(0)
  })

  it('不是 WAV 的数据会返回 null，而不是读出乱码', () => {
    expect(readWavHeader(new ArrayBuffer(10))).toBeNull()
    expect(readWavHeader(new TextEncoder().encode('hello world').buffer as ArrayBuffer)).toBeNull()
  })
})
