import { describe, expect, it } from 'vitest'
import { parseSoundfontText } from '@audio/instruments'

/**
 * soundfont 解析是纯函数，可以脱离浏览器测。
 * 真正加载解码走 e2e（tests/e2e/piano.spec.ts）。
 */
describe('parseSoundfontText', () => {
  it('从 MIDI.js 格式里抽出音名与 base64', () => {
    const text = `if (typeof(MIDI) === 'undefined') var MIDI = {};
MIDI.Soundfont.acoustic_grand_piano = {
"A0": "data:audio/ogg;base64,AAAA",
"C4": "data:audio/ogg;base64,BBBB",
"C8": "data:audio/ogg;base64,CCCC"
}`
    const parsed = parseSoundfontText(text)
    expect(parsed).toEqual([
      { midi: 21, base64: 'AAAA' },
      { midi: 60, base64: 'BBBB' },
      { midi: 108, base64: 'CCCC' },
    ])
  })

  it('音名够换算成标准 MIDI：C4 = 60，A4 = 69', () => {
    const text = '{"C4": "data:audio/ogg;base64,AA", "A4": "data:audio/ogg;base64,BB"}'
    const parsed = parseSoundfontText(text)
    expect(parsed.map((item) => item.midi)).toEqual([60, 69])
  })

  it('降号也要认：FluidR3_GM 的黑键写作 Bb、Db 而不是 A#、C#', () => {
    const text =
      '{"Bb0": "data:audio/ogg;base64,AA", "Db4": "data:audio/ogg;base64,BB", "Eb5": "data:audio/ogg;base64,CC"}'
    const parsed = parseSoundfontText(text)
    expect(parsed.map((item) => item.midi)).toEqual([22, 61, 75])
  })

  it('按音高升序返回，播放时找最近采样才不用每次排序', () => {
    const text = '{"C4":"data:audio/ogg;base64,AA","A0":"data:audio/ogg;base64,BB"}'
    expect(parseSoundfontText(text).map((item) => item.midi)).toEqual([21, 60])
  })

  it('没有匹配内容时返回空数组，不抛错', () => {
    expect(parseSoundfontText('随便一段不含采样的文本')).toEqual([])
  })
})
