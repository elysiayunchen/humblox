import { describe, expect, it } from 'vitest'
import { hzToMidi, midiToHz } from '@core/pitch'

describe('音高换算', () => {
  it('A4（MIDI 69）是 440 Hz', () => {
    expect(midiToHz(69)).toBeCloseTo(440, 6)
  })

  it('低一个八度是频率减半', () => {
    expect(midiToHz(57)).toBeCloseTo(220, 6)
    expect(midiToHz(81)).toBeCloseTo(880, 6)
  })

  it('MIDI 到频率再到 MIDI 是恒等变换', () => {
    for (const midi of [36, 55, 60, 69, 88, 108]) {
      expect(hzToMidi(midiToHz(midi))).toBeCloseTo(midi, 6)
    }
  })

  it('频率到 MIDI 保留小数，用于衡量音分偏差', () => {
    const slightlySharp = midiToHz(60) * 2 ** (30 / 1200)
    expect(hzToMidi(slightlySharp)).toBeCloseTo(60.3, 3)
  })
})
