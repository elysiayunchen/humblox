import { describe, expect, it } from 'vitest'
import { computePeaks } from '@core/waveform'

describe('computePeaks', () => {
  it('把采样压成指定数量的桶', () => {
    const samples = new Float32Array(100).fill(0.5)
    expect(computePeaks(samples, 10)).toHaveLength(10)
  })

  it('每个桶取绝对值最大的采样（峰值而不是平均）', () => {
    const samples = new Float32Array([0.1, -0.9, 0.2, 0.3])
    const peaks = computePeaks(samples, 2)
    expect(peaks[0]).toBeCloseTo(0.9, 5)
    expect(peaks[1]).toBeCloseTo(0.3, 5)
  })

  it('空输入返回全零，不抛错', () => {
    expect(Array.from(computePeaks(new Float32Array(0), 4))).toEqual([0, 0, 0, 0])
  })

  it('桶数多于采样数时，每个桶至少覆盖一个采样', () => {
    const peaks = computePeaks(new Float32Array([1]), 4)
    expect(Array.from(peaks)).toEqual([1, 1, 1, 1])
  })

  it('短促的尖峰不会被抹平', () => {
    const samples = new Float32Array(1000)
    samples[500] = 1
    const peaks = computePeaks(samples, 50)
    expect(Math.max(...peaks)).toBeCloseTo(1, 5)
  })
})
