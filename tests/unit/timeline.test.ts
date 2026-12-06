import { describe, expect, it } from 'vitest'
import {
  clampStartSec,
  clipEndSec,
  defaultTrackName,
  expandTrackNotes,
  nextClipStartSec,
  timelineDurationSec,
  scheduleTimeline,
  snapSec,
  snapUpSec,
  type NoteSource,
  type Track,
} from '@core/timeline'
import type { RawNote } from '@core/types'

function note(startSeconds: number, durSeconds: number, midi = 60): RawNote {
  return { startSeconds, durSeconds, midi, amplitude: 0.8 }
}

function source(id: string, durationSec: number, notes: RawNote[]): NoteSource {
  return { id, durationSec, notes }
}

function track(patch: Partial<Track> = {}): Track {
  return {
    id: 't1',
    name: '主旋律',
    instrumentId: 'acoustic_grand_piano',
    gain: 1,
    muted: false,
    clips: [{ id: 'c1', sourceId: 's1', startSec: 0, durationSec: 2 }],
    ...patch,
  }
}

const oneBar = source('s1', 2, [note(0, 0.5, 60), note(0.5, 0.5, 64), note(1, 0.5, 67)])

describe('时间轴的基本量', () => {
  it('片段结束时间等于起点加长度', () => {
    expect(clipEndSec({ id: 'c', sourceId: 's', startSec: 3, durationSec: 2.5 })).toBeCloseTo(5.5)
  })

  it('空工程长度是 0，多轨取最远的那个结尾', () => {
    expect(timelineDurationSec([])).toBe(0)
    const tracks = [
      track({ clips: [{ id: 'a', sourceId: 's1', startSec: 0, durationSec: 2 }] }),
      track({ id: 't2', clips: [{ id: 'b', sourceId: 's1', startSec: 3, durationSec: 2 }] }),
    ]
    expect(timelineDurationSec(tracks)).toBe(5)
  })
})

describe('片段展开成音符', () => {
  it('按片段起点整体后移，音符相对关系不变', () => {
    const notes = expandTrackNotes(
      track({ clips: [{ id: 'c1', sourceId: 's1', startSec: 4, durationSec: 2 }] }),
      new Map([['s1', oneBar]]),
    )
    expect(notes.map((item) => item.startSeconds)).toEqual([4, 4.5, 5])
    expect(notes.map((item) => item.midi)).toEqual([60, 64, 67])
  })

  it('片段比录音长就自动循环铺满', () => {
    const notes = expandTrackNotes(
      track({ clips: [{ id: 'c1', sourceId: 's1', startSec: 0, durationSec: 4 }] }),
      new Map([['s1', oneBar]]),
    )
    // 两遍，共 6 个音
    expect(notes).toHaveLength(6)
    expect(notes.map((item) => item.startSeconds)).toEqual([0, 0.5, 1, 2, 2.5, 3])
  })

  it('循环的最后一遍只铺到片段末尾，不越界', () => {
    const notes = expandTrackNotes(
      track({ clips: [{ id: 'c1', sourceId: 's1', startSec: 0, durationSec: 3 }] }),
      new Map([['s1', oneBar]]),
    )
    // 第二遍从 2 秒开始，落在 0–3 里的有 2.0 和 2.5，起点正好 3.0 的那个被挡在片段外
    expect(notes.map((item) => item.startSeconds)).toEqual([0, 0.5, 1, 2, 2.5])
  })

  it('跨过片段末尾的音符会被切短，不会漏到下一块积木上', () => {
    const longNote = source('s2', 4, [note(0.5, 3)])
    const notes = expandTrackNotes(
      track({ clips: [{ id: 'c1', sourceId: 's2', startSec: 0, durationSec: 1.5 }] }),
      new Map([['s2', longNote]]),
    )
    expect(notes).toHaveLength(1)
    expect(notes[0]?.durSeconds).toBeCloseTo(1)
  })

  it('静音的轨道不产出音符', () => {
    const notes = expandTrackNotes(
      track({ muted: true }),
      new Map([['s1', oneBar]]),
    )
    expect(notes).toHaveLength(0)
  })

  it('音量会乘进力度里', () => {
    const notes = expandTrackNotes(
      track({ gain: 0.5, clips: [{ id: 'c1', sourceId: 's1', startSec: 0, durationSec: 2 }] }),
      new Map([['s1', oneBar]]),
    )
    expect(notes[0]?.amplitude).toBeCloseTo(0.4)
  })

  it('片段指向不存在的录音时安静跳过，不抛错', () => {
    const notes = expandTrackNotes(track(), new Map())
    expect(notes).toHaveLength(0)
  })

  it('空录音（0 个音符）不会死循环', () => {
    const empty = source('s3', 1, [])
    const notes = expandTrackNotes(
      track({ clips: [{ id: 'c1', sourceId: 's3', startSec: 0, durationSec: 10 }] }),
      new Map([['s3', empty]]),
    )
    expect(notes).toHaveLength(0)
  })
})

describe('整体排程', () => {
  it('一条轨一份排程，音色和音符各自独立', () => {
    const tracks = [
      track({ id: 't1', instrumentId: 'acoustic_grand_piano' }),
      track({
        id: 't2',
        instrumentId: 'orchestral_harp',
        clips: [{ id: 'c2', sourceId: 's1', startSec: 2, durationSec: 2 }],
      }),
    ]
    const scheduled = scheduleTimeline(tracks, new Map([['s1', oneBar]]))
    expect(scheduled).toHaveLength(2)
    expect(scheduled[0]?.instrumentId).toBe('acoustic_grand_piano')
    expect(scheduled[1]?.instrumentId).toBe('orchestral_harp')
    expect(scheduled[0]?.noteCount).toBe(3)
    expect(scheduled[1]?.notes[0]?.startSeconds).toBe(2)
  })

  it('同一轨里的不同块可以各用各的音色，互不影响', () => {
    const other = source('s2', 2, [note(0, 0.5, 72), note(0.5, 0.5, 76), note(1, 0.5, 79)])
    const tracks = [
      track({
        instrumentId: 'acoustic_grand_piano',
        clips: [
          { id: 'c1', sourceId: 's1', startSec: 0, durationSec: 2, instrumentId: 'koto' },
          { id: 'c2', sourceId: 's2', startSec: 2, durationSec: 2, instrumentId: 'flute' },
        ],
      }),
    ]
    const scheduled = scheduleTimeline(
      tracks,
      new Map([
        ['s1', oneBar],
        ['s2', other],
      ]),
    )
    expect(scheduled).toHaveLength(2)
    expect(scheduled.map((item) => item.instrumentId)).toEqual(['koto', 'flute'])
    expect(scheduled[0]?.noteCount).toBe(3)
    expect(scheduled[1]?.noteCount).toBe(3)
    expect(scheduled[1]?.notes[0]?.startSeconds).toBe(2)
  })
})

describe('拖动与吸附', () => {
  it('按 0.25 秒吸附', () => {
    expect(snapSec(1.1)).toBe(1)
    expect(snapSec(1.2)).toBe(1.25)
    expect(snapSec(1.37)).toBe(1.25)
    expect(snapSec(1.4)).toBe(1.5)
    expect(snapSec(0)).toBe(0)
  })

  it('接续用向上吸附：宁可留缝，也不能压到上一段尾巴上', () => {
    expect(snapUpSec(3.01)).toBe(3.25)
    expect(snapUpSec(3.0)).toBe(3)
    expect(snapUpSec(3.1)).toBe(3.25)
  })

  it('网格为 0 时不吸附', () => {
    expect(snapSec(1.234, 0)).toBeCloseTo(1.234)
  })

  it('起点不能为负，也不能跑到天边', () => {
    expect(clampStartSec(-5)).toBe(0)
    expect(clampStartSec(12)).toBe(12)
    expect(clampStartSec(99_999)).toBe(600)
    expect(clampStartSec(Number.NaN)).toBe(0)
  })

  it('新片段接在现有内容后面', () => {
    expect(nextClipStartSec([])).toBe(0)
    const tracks = [track({ clips: [{ id: 'a', sourceId: 's1', startSec: 0, durationSec: 3.1 }] })]
    expect(nextClipStartSec(tracks)).toBe(3.25)
  })

  it('轨道名按顺序给，不出现乐理词汇', () => {
    expect(defaultTrackName(0)).toBe('主旋律')
    expect(defaultTrackName(1)).toBe('和声')
    expect(defaultTrackName(99)).toBe('轨道 100')
    for (let i = 0; i < 8; i += 1) {
      expect(defaultTrackName(i)).not.toMatch(/调|和弦|音阶|BPM|小节/)
    }
  })
})
