import { describe, expect, it } from 'vitest'
import type { RawNote } from '@core/types'
import {
  countOutOfKey,
  estimateKey,
  fitNotesToKey,
  fitRange,
  keyPitchClasses,
  nearestScaleMidi,
  octaveShiftForRange,
  pitchClass,
  snapNotesToScale,
  tonicInterval,
  transposeNotes,
  type MusicalKey,
} from '@core/theory'

function note(startSeconds: number, durSeconds: number, midi: number): RawNote {
  return { startSeconds, durSeconds, midi, amplitude: 0.8 }
}

/** 把「音名+时长」的简写旋律摊成 RawNote，起点按顺序累加 */
function melody(steps: Array<[string, number, number]>): RawNote[] {
  const SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
  let t = 0
  return steps.map(([name, octave, dur]) => {
    const letter = name.charAt(0)
    const accidental = name.slice(1)
    let pc = SEMITONE[letter] ?? 0
    if (accidental.startsWith('#')) pc += accidental.length
    if (accidental.startsWith('b')) pc -= accidental.length
    const midi = (octave + 1) * 12 + pc
    const out = note(t, dur, midi)
    t += dur
    return out
  })
}

const C_MAJOR: MusicalKey = { tonic: 'C', mode: 'major' }
const A_MINOR: MusicalKey = { tonic: 'A', mode: 'minor' }
const G_MAJOR: MusicalKey = { tonic: 'G', mode: 'major' }
const F_MAJOR: MusicalKey = { tonic: 'F', mode: 'major' }

describe('音级与调性音阶表', () => {
  it('任意正负 MIDI 都折到 0–11', () => {
    expect(pitchClass(60)).toBe(0)
    expect(pitchClass(61.4)).toBe(1)
    expect(pitchClass(-1)).toBe(11)
  })

  it('C 大调与 A 小调的七个音级来自 tonal，升序无重复', () => {
    expect(keyPitchClasses(C_MAJOR)).toEqual([0, 2, 4, 5, 7, 9, 11])
    expect(keyPitchClasses(A_MINOR)).toEqual([0, 2, 4, 5, 7, 9, 11])
    expect(keyPitchClasses(F_MAJOR)).toEqual([0, 2, 4, 5, 7, 9, 10])
  })

  it('不认识的调名直接报错，不静默返回空表', () => {
    expect(() => keyPitchClasses({ tonic: 'H', mode: 'major' })).toThrow()
  })
})

describe('自动找调', () => {
  it('C 大调音阶旋律判为 C 大调，且有把握', () => {
    const notes = melody([
      ['C', 4, 0.5], ['D', 4, 0.3], ['E', 4, 0.5], ['F', 4, 0.3], ['G', 4, 0.5],
      ['A', 4, 0.3], ['B', 4, 0.3], ['C', 5, 0.7], ['G', 4, 0.4], ['C', 5, 0.8],
    ])
    const result = estimateKey(notes)
    expect(result.key).toEqual({ tonic: 'C', mode: 'major' })
    expect(result.confidence).toBeGreaterThan(0.5)
    expect(result.alternatives.length).toBeGreaterThan(0)
    expect(result.alternatives[0]?.score).toBeLessThanOrEqual(1)
  })

  it('以 A 和 E 为主的旋律判为 A 小调，不是它的关系大调', () => {
    const notes = melody([
      ['A', 3, 0.6], ['C', 4, 0.25], ['E', 4, 0.6], ['A', 4, 0.6],
      ['G', 4, 0.25], ['A', 4, 0.5], ['E', 4, 0.6], ['A', 4, 1.0],
    ])
    const result = estimateKey(notes)
    expect(result.key).toEqual({ tonic: 'A', mode: 'minor' })
  })

  it('带升号的调也能认：G 大调旋律（含 F#）判为 G 大调', () => {
    const notes = melody([
      ['G', 4, 0.6], ['A', 4, 0.25], ['B', 4, 0.4], ['C', 5, 0.3],
      ['D', 5, 0.6], ['F#', 4, 0.3], ['G', 4, 0.9],
    ])
    const result = estimateKey(notes)
    expect(result.key).toEqual({ tonic: 'G', mode: 'major' })
  })

  it('时长越长的音权重越大：同一组音级里长音决定主音', () => {
    const inD = melody([['D', 4, 2.0], ['A', 4, 0.2], ['F#', 4, 0.2], ['D', 4, 2.0]])
    expect(estimateKey(inD).key.tonic).toBe('D')
  })

  it('空输入返回零把握的占位结果，不抛错', () => {
    const result = estimateKey([])
    expect(result.confidence).toBe(0)
    expect(result.alternatives).toEqual([])
  })
})

describe('贴调（吸到最近的调内音）', () => {
  it('两边一样近时往下吸：C 大调里的 C# 落到 C', () => {
    expect(nearestScaleMidi(61, keyPitchClasses(C_MAJOR))).toBe(60)
  })

  it('调内的音原样不动', () => {
    const allowed = keyPitchClasses(C_MAJOR)
    expect(nearestScaleMidi(60, allowed)).toBe(60)
    expect(nearestScaleMidi(65, allowed)).toBe(65)
    expect(nearestScaleMidi(71, allowed)).toBe(71)
  })

  it('F 大调里的 B 落到 Bb（最近的调内音）', () => {
    expect(nearestScaleMidi(71, keyPitchClasses(F_MAJOR))).toBe(70)
  })

  it('snapNotesToScale 返回新数组，原音符不被改写', () => {
    const original = [note(0, 0.5, 61), note(0.5, 0.5, 65)]
    const snapped = snapNotesToScale(original, C_MAJOR)
    expect(snapped.map(n => n.midi)).toEqual([60, 65])
    expect(original.map(n => n.midi)).toEqual([61, 65])
    expect(countOutOfKey(snapped, C_MAJOR)).toBe(0)
  })
})

describe('跨片段对调', () => {
  it('主音之间取最省力的移动：C→G 降 5 个半音，C→F 升 5 个半音，同调不动', () => {
    expect(tonicInterval(C_MAJOR, G_MAJOR)).toBe(-5)
    expect(tonicInterval(C_MAJOR, F_MAJOR)).toBe(5)
    expect(tonicInterval(C_MAJOR, C_MAJOR)).toBe(0)
    expect(tonicInterval(A_MINOR, C_MAJOR)).toBe(3)
    expect(tonicInterval(C_MAJOR, { tonic: 'A', mode: 'minor' })).toBe(-3)
  })

  it('G 大调旋律放进 C 大调：整段平移后调外音为 0，音一个不少', () => {
    const gMelody = melody([
      ['G', 4, 0.5], ['A', 4, 0.4], ['B', 4, 0.4], ['D', 5, 0.5],
      ['F#', 4, 0.4], ['G', 4, 0.8],
    ])
    const fitted = fitNotesToKey(gMelody, G_MAJOR, C_MAJOR)
    expect(fitted).toHaveLength(gMelody.length)
    expect(countOutOfKey(fitted, C_MAJOR)).toBe(0)
    // G→C 取 +5：G4(67) → C5(72)，F#4(66) → B4(71)，都还在 C 大调音阶上
    expect(fitted[0]?.midi).toBe(72)
    expect(fitted[4]?.midi).toBe(71)
    // 平移后的音全部落在 C 大调音阶上
    const allowed = new Set(keyPitchClasses(C_MAJOR))
    for (const n of fitted) expect(allowed.has(pitchClass(n.midi))).toBe(true)
  })

  it('大小调互换也只保证调内音为 0', () => {
    const melodyInDMinor = melody([['D', 4, 0.6], ['F', 4, 0.4], ['A', 4, 0.5], ['C', 5, 0.4], ['D', 5, 0.8]])
    const fitted = fitNotesToKey(melodyInDMinor, { tonic: 'D', mode: 'minor' }, C_MAJOR)
    expect(countOutOfKey(fitted, C_MAJOR)).toBe(0)
  })

  it('transposeNotes 不修改原数组，0 半音也返回副本', () => {
    const original = [note(0, 0.5, 60)]
    const copy = transposeNotes(original, 0)
    expect(copy).not.toBe(original)
    expect(copy[0]).not.toBe(original[0])
  })
})

describe('M3 验收预演：基准集两两拼接（435 组）调外音为 0', () => {
  // 确定性伪随机（LCG），不依赖 Math.random，回放稳定
  let seed = 20261230
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const TONICS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

  // 30 段片段：24 个大小调各一段，再回绕 6 段，覆盖所有调号
  const clips = Array.from({ length: 30 }, (_, index) => {
    const key: MusicalKey = {
      tonic: TONICS[index % 12] ?? 'C',
      mode: index % 2 === 0 ? 'major' : 'minor',
    }
    const allowed = keyPitchClasses(key)
    const count = 4 + Math.floor(rand() * 5)
    const notes: RawNote[] = []
    let pcIndex = Math.floor(rand() * allowed.length)
    let t = 0
    for (let i = 0; i < count; i += 1) {
      // 大部分走相邻音级，偶尔跳一下，像人能哼出来的轮廓
      const step = rand() < 0.7 ? (rand() < 0.5 ? 1 : -1) : Math.floor(rand() * 7) - 3
      pcIndex = (pcIndex + step + allowed.length * 4) % allowed.length
      const octave = 4 + (rand() < 0.25 ? 1 : 0)
      const midi = (octave + 1) * 12 + (allowed[pcIndex] ?? 0)
      notes.push(note(t, 0.25 + rand() * 0.5, midi))
      t += 0.5
    }
    return { key, notes }
  })

  it('30 段片段两两拼接 435 组，输出调外音数量为 0', () => {
    let pairs = 0
    for (let i = 0; i < clips.length; i += 1) {
      for (let j = i + 1; j < clips.length; j += 1) {
        // 双向都要成立：谁是主旋律，另一方都得贴进它的调
        const forward = fitNotesToKey(clips[j]!.notes, clips[j]!.key, clips[i]!.key)
        const backward = fitNotesToKey(clips[i]!.notes, clips[i]!.key, clips[j]!.key)
        expect(countOutOfKey(forward, clips[i]!.key)).toBe(0)
        expect(countOutOfKey(backward, clips[j]!.key)).toBe(0)
        expect(forward).toHaveLength(clips[j]!.notes.length)
        expect(backward).toHaveLength(clips[i]!.notes.length)
        pairs += 1
      }
    }
    expect(pairs).toBe(435)
  })
})

describe('八度音域适配', () => {
  it('旋律已在音域内就不动', () => {
    const notes = [note(0, 0.5, 60), note(0.5, 0.5, 64), note(1, 0.5, 67)]
    expect(octaveShiftForRange(notes, 36, 96)).toBe(0)
    expect(octaveShiftForRange(notes, 21, 108)).toBe(0)
  })

  it('整体偏高时降八度，偏低时升八度，且只动八度的整数倍', () => {
    const high = [note(0, 0.5, 84), note(0.5, 0.5, 88)]
    expect(octaveShiftForRange(high, 48, 72)).toBe(-24)
    expect(octaveShiftForRange([note(0, 0.5, 80), note(0.5, 0.5, 84)], 48, 72)).toBe(-12)
    const low = [note(0, 0.5, 36), note(0.5, 0.5, 40)]
    expect(octaveShiftForRange(low, 60, 84)).toBe(24)
  })

  it('有多档合法八度时挑移动量最小的一档', () => {
    // 77–79 塞进 48–96：可降一个八度也可不降？77>72 被上限排除的只有降一档
    const notes = [note(0, 0.5, 77), note(0.5, 0.5, 79)]
    expect(octaveShiftForRange(notes, 48, 96)).toBe(0)
    expect(octaveShiftForRange(notes, 48, 72)).toBe(-12)
  })

  it('旋律跨度比音域还宽时按中心对齐，不硬塞', () => {
    const wide = [note(0, 0.5, 40), note(0.5, 0.5, 90)]
    const shift = octaveShiftForRange(wide, 60, 84)
    expect(shift % 12).toBe(0)
    const center = (40 + 90) / 2 + shift
    expect(Math.abs(center - 72)).toBeLessThanOrEqual(6)
  })

  it('空片段返回 0，fitRange 不修改原数组', () => {
    expect(octaveShiftForRange([], 60, 72)).toBe(0)
    const original = [note(0, 0.5, 84)]
    const fitted = fitRange(original, 48, 72)
    expect(fitted[0]?.midi).toBe(72)
    expect(original[0]?.midi).toBe(84)
  })
})