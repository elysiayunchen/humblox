import { describe, expect, it } from 'vitest'
import { decodeVlq, encodeMidi, encodeVlq, readMidi, type MidiPart } from '@core/midi'

describe('可变长度量编码', () => {
  it('小于 128 的值只占一个字节', () => {
    expect(encodeVlq(0)).toEqual([0x00])
    expect(encodeVlq(127)).toEqual([0x7f])
  })

  it('大值按 7 位一组拆分，最高位标记“后面还有”', () => {
    expect(encodeVlq(128)).toEqual([0x81, 0x00])
    expect(encodeVlq(16383)).toEqual([0xff, 0x7f])
    expect(encodeVlq(16384)).toEqual([0x81, 0x80, 0x00])
  })

  it('编码再解码能还原', () => {
    for (const value of [0, 1, 127, 128, 480, 960, 16_383, 16_384, 100_000]) {
      const bytes = new Uint8Array(encodeVlq(value))
      expect(decodeVlq(bytes, 0).value).toBe(value)
    }
  })

  it('负数当成 0，不会写出非法字节', () => {
    expect(encodeVlq(-5)).toEqual([0x00])
  })
})

function note(startSeconds: number, durSeconds: number, midi: number, amplitude = 0.8) {
  return { startSeconds, durSeconds, midi, amplitude }
}

describe('MIDI 文件结构', () => {
  const part: MidiPart = {
    name: '钢琴',
    program: 0,
    notes: [note(0, 1, 60), note(1, 0.5, 64), note(2, 2, 67)],
  }

  it('开头是 MThd，格式 1，后面跟着 MTrk', () => {
    const bytes = encodeMidi([part])
    const tag = String.fromCharCode(...bytes.slice(0, 4))
    expect(tag).toBe('MThd')
    const trackTag = String.fromCharCode(...bytes.slice(14, 18))
    expect(trackTag).toBe('MTrk')
  })

  it('解析回来的格式与分辨率对得上', () => {
    const parsed = readMidi(encodeMidi([part]))
    expect(parsed.format).toBe(1)
    expect(parsed.ppq).toBe(480)
  })

  it('默认速度是 120，一秒钟正好两拍', () => {
    const parsed = readMidi(encodeMidi([part]))
    expect(parsed.bpm).toBe(120)
  })

  it('一条速度轨 + 每种乐器一条轨', () => {
    const parsed = readMidi(
      encodeMidi([
        { name: '钢琴', program: 0, notes: [note(0, 1, 60)] },
        { name: '竖琴', program: 46, notes: [note(0, 1, 72)] },
      ]),
    )
    expect(parsed.tracks).toHaveLength(3)
    expect(parsed.tracks[0]?.name).toBe('humblox')
    expect(parsed.tracks[1]?.name).toBe('钢琴')
    expect(parsed.tracks[2]?.name).toBe('竖琴')
  })

  it('音色程序号写进去了，别的软件才知道用弦乐还是钢琴', () => {
    const parsed = readMidi(
      encodeMidi([
        { name: '竖琴', program: 46, notes: [note(0, 1, 60)] },
        { name: '贝斯', program: 32, notes: [note(0, 1, 40)] },
      ]),
    )
    expect(parsed.tracks[1]?.program).toBe(46)
    expect(parsed.tracks[2]?.program).toBe(32)
  })

  it('通道 10 留给鼓组：十二种乐器各占一个通道，谁都不会落到它上面', () => {
    const parts = Array.from({ length: 12 }, (_, index) => ({
      name: `乐器${index}`,
      program: index,
      notes: [note(0, 1, 60)],
    }))
    const parsed = readMidi(encodeMidi(parts))
    const channels = parsed.tracks.flatMap((track) => track.notes.map((item) => item.channel))
    expect(channels).toHaveLength(12)
    expect(new Set(channels).size).toBe(12)
    // 通道从 0 数，第 10 通道（GM 鼓组）就是 9
    expect(channels).not.toContain(9)
  })
})

describe('MIDI 里的音符', () => {
  it('音高、起点、时长都能原样读回来', () => {
    const part: MidiPart = {
      name: '钢琴',
      program: 0,
      notes: [note(0.5, 1.25, 64, 0.9), note(2, 0.5, 67, 0.6)],
    }
    const parsed = readMidi(encodeMidi([part]))
    const notes = parsed.tracks[1]?.notes ?? []
    expect(notes).toHaveLength(2)

    const first = notes.find((item) => item.midi === 64)
    expect(first?.startSec).toBeCloseTo(0.5, 2)
    expect(first?.durSec).toBeCloseTo(1.25, 2)

    const second = notes.find((item) => item.midi === 67)
    expect(second?.startSec).toBeCloseTo(2, 2)
    expect(second?.durSec).toBeCloseTo(0.5, 2)
  })

  it('力度按 1–127 写，静音也至少是 1', () => {
    const parsed = readMidi(
      encodeMidi([{ name: 'p', program: 0, notes: [note(0, 1, 60, 1), note(1, 1, 61, 0)] }]),
    )
    const notes = parsed.tracks[1]?.notes ?? []
    expect(notes.find((item) => item.midi === 60)?.velocity).toBe(127)
    expect(notes.find((item) => item.midi === 61)?.velocity).toBe(1)
  })

  it('时长极短的音不会被吞掉', () => {
    const parsed = readMidi(encodeMidi([{ name: 'p', program: 0, notes: [note(0, 0.001, 60)] }]))
    const notes = parsed.tracks[1]?.notes ?? []
    expect(notes).toHaveLength(1)
    expect(notes[0]?.durSec).toBeGreaterThan(0)
  })

  it('同一个音高连续两次，不会配错对', () => {
    const parsed = readMidi(
      encodeMidi([{ name: 'p', program: 0, notes: [note(0, 0.5, 60), note(1, 0.5, 60)] }]),
    )
    const notes = parsed.tracks[1]?.notes ?? []
    expect(notes).toHaveLength(2)
    expect(notes.map((item) => item.startSec).sort((a, b) => a - b)).toEqual([0, 1])
  })

  it('音高超出 0–127 会被夹住，不写出非法字节', () => {
    const parsed = readMidi(
      encodeMidi([{ name: 'p', program: 0, notes: [note(0, 1, 200), note(1, 1, -5)] }]),
    )
    const notes = parsed.tracks[1]?.notes ?? []
    expect(notes.map((item) => item.midi).sort((a, b) => a - b)).toEqual([0, 127])
  })

  it('空工程也能生成能被解析的文件', () => {
    const parsed = readMidi(encodeMidi([]))
    expect(parsed.tracks).toHaveLength(1)
    expect(parsed.tracks[0]?.notes).toHaveLength(0)
  })

  it('自定义速度会写进速度事件，换算关系不变', () => {
    const parsed = readMidi(
      encodeMidi([{ name: 'p', program: 0, notes: [note(0, 1, 60)] }], { bpm: 90 }),
    )
    expect(parsed.bpm).toBe(90)
    // 90 BPM 下 1 秒 = 1.5 拍，音符起点仍是 0
    expect(parsed.tracks[1]?.notes[0]?.startSec).toBeCloseTo(0, 2)
  })
})
