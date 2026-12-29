import { describe, expect, it } from 'vitest'
import { removeHarmonicArtifacts } from '@core/pitchArtifacts'
import type { RawNote } from '@core/types'

function note(startSeconds: number, durSeconds: number, midi: number, amplitude = 0.7): RawNote {
  return { startSeconds, durSeconds, midi, amplitude }
}

describe('短弱谐波伪音过滤', () => {
  it('移除与低音基频同步的五次谐波高音', () => {
    const fundamental = note(9.27, 0.24, 51)
    const artifact = note(9.29, 0.09, 79, 0.29)

    expect(removeHarmonicArtifacts([fundamental, artifact], [fundamental])).toEqual([
      fundamental,
    ])
  })

  it('移除与中音基频同步的二次谐波高音', () => {
    const fundamental = note(11.16, 0.2, 54)
    const artifact = note(11.19, 0.09, 66, 0.38)

    expect(removeHarmonicArtifacts([fundamental, artifact], [fundamental])).toEqual([
      fundamental,
    ])
  })

  it('稳定高音或响亮高音不会被误删', () => {
    const highNote = note(14.49, 0.23, 66, 0.74)
    const shortLoudHigh = note(15.67, 0.15, 66, 0.59)
    const fundamental = note(14.49, 0.23, 54)

    expect(
      removeHarmonicArtifacts([highNote, shortLoudHigh], [fundamental]),
    ).toEqual([highNote, shortLoudHigh])
  })

  it('存在独立的同音高基频证据时保留对应高音', () => {
    const highNote = note(14.49, 0.09, 66, 0.38)
    const lowerFundamental = note(14.49, 0.2, 54)
    const directHigh = note(14.49, 0.2, 66)

    expect(
      removeHarmonicArtifacts([highNote], [lowerFundamental, directHigh]),
    ).toEqual([highNote])
  })
})
