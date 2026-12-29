/**
 * 乐理内核（M3）：自动找调、贴调、跨片段对调、八度音域适配。
 *
 * 全是纯函数，不碰浏览器 API，也不碰工程存储。输入是转谱出来的 RawNote（时间单位秒），
 * 输出是新数组，不改原对象。音阶与音名换算统一走 tonal，不自己手搓音阶表。
 *
 * 用词说明（仅代码内）：界面上的「明亮 / 忧郁」对应这里的 major / minor 调式，
 * 「高一点 / 低一点」对应 transpose 的半音数。界面上不出现这些词（P3）。
 */
import { Note as TonalNote, Scale } from 'tonal'
import type { RawNote } from './types'

export type Mode = 'major' | 'minor'

export interface MusicalKey {
  /** 主音音名，如 C、F#、Bb */
  tonic: string
  mode: Mode
}

export interface KeyGuess extends MusicalKey {
  /** 与音级分布直方图的皮尔逊相关系数，范围 -1 到 1，越大越吻合 */
  score: number
}

export interface KeyEstimate {
  key: MusicalKey
  /**
   * 把握程度，0 到 1。由「最佳与次佳的分差」和「最佳相关系数」共同决定：
   * 分差越大、吻合越好越接近 1。低于 UNCERTAIN_KEY_CONFIDENCE 时界面应给出另一个候选。
   */
  confidence: number
  /** 次佳到第四佳的候选，按得分从高到低。把握不大时取 alternatives[0] 让用户二选一听 */
  alternatives: KeyGuess[]
}

/** 低于这个把握度，自动找调的结果需要用户听两种再选（PLAN 6.6 第 1 条） */
export const UNCERTAIN_KEY_CONFIDENCE = 0.5

const CHROMATIC = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const

/**
 * Krumhansl–Schmuckler 调性轮廓：人类听者对每个音级的「归属感」评分。
 * 下标 0 是主音，依次上行到 11。大调、小调各一套，是公开论文里的标准常量。
 */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

/** 把任意音高折到 0–11 的十二个音级 */
export function pitchClass(midi: number): number {
  const rounded = Math.round(midi)
  return ((rounded % 12) + 12) % 12
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(value, 0), 1)
}

/** 一个调性允许的 7 个音级（0–11，升序）。调名非法时抛错，不静默返回空数组。 */
export function keyPitchClasses(key: MusicalKey): number[] {
  const scale = Scale.get(`${key.tonic} ${key.mode}`)
  if (scale.notes.length === 0) {
    throw new Error(`无法识别的调性：${key.tonic} ${key.mode}`)
  }
  const pcs = new Set<number>()
  for (const name of scale.notes) {
    const chroma = TonalNote.chroma(name)
    if (typeof chroma === 'number') pcs.add(((chroma % 12) + 12) % 12)
  }
  return [...pcs].sort((a, b) => a - b)
}

function pearson(a: readonly number[], b: readonly number[]): number {
  const n = a.length
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < n; i += 1) {
    meanA += a[i] ?? 0
    meanB += b[i] ?? 0
  }
  meanA /= n
  meanB /= n
  let num = 0
  let denA = 0
  let denB = 0
  for (let i = 0; i < n; i += 1) {
    const da = (a[i] ?? 0) - meanA
    const db = (b[i] ?? 0) - meanB
    num += da * db
    denA += da * da
    denB += db * db
  }
  if (denA <= 1e-12 || denB <= 1e-12) return 0
  return num / Math.sqrt(denA * denB)
}

/** 把某个调性轮廓旋转成「主音在 tonicPc 上」的 12 维分布 */
function rotatedProfile(profile: readonly number[], tonicPc: number): number[] {
  const out = new Array<number>(12)
  for (let pc = 0; pc < 12; pc += 1) {
    out[pc] = profile[(pc - tonicPc + 12) % 12] ?? 0
  }
  return out
}

/** 所有待选的 24 个大小调 */
function candidateKeys(): MusicalKey[] {
  const out: MusicalKey[] = []
  for (let pc = 0; pc < 12; pc += 1) {
    const tonic = CHROMATIC[pc] ?? 'C'
    out.push({ tonic, mode: 'major' })
    out.push({ tonic, mode: 'minor' })
  }
  return out
}

/**
 * 自动找调：按时长加权统计 12 个音级，与 24 个大小调轮廓逐一做相关，取最高者。
 *
 * - 空输入或全零时长：返回 C 大调、confidence 0、alternatives 空，调用方据此走「点几下定速」或让用户二选一。
 * - 时长越长的音权重越大；时长为 0 的音也给一点最小权重，避免整段被清零。
 */
export function estimateKey(notes: readonly RawNote[]): KeyEstimate {
  const histogram = new Array<number>(12).fill(0)
  let total = 0
  for (const note of notes) {
    const weight = Math.max(Number.isFinite(note.durSeconds) ? note.durSeconds : 0, 1e-3)
    const pc = pitchClass(note.midi)
    histogram[pc] = (histogram[pc] ?? 0) + weight
    total += weight
  }
  if (notes.length === 0 || total <= 0) {
    return { key: { tonic: 'C', mode: 'major' }, confidence: 0, alternatives: [] }
  }

  const guesses: KeyGuess[] = []
  for (const key of candidateKeys()) {
    const tonicPc = TonalNote.chroma(key.tonic)
    if (typeof tonicPc !== 'number') continue
    const profile = key.mode === 'major' ? MAJOR_PROFILE : MINOR_PROFILE
    const score = pearson(histogram, rotatedProfile(profile, tonicPc))
    guesses.push({ ...key, score })
  }
  guesses.sort((a, b) => b.score - a.score)

  const best = guesses[0]
  if (best === undefined) {
    return { key: { tonic: 'C', mode: 'major' }, confidence: 0, alternatives: [] }
  }
  const second = guesses[1]
  const gap = second === undefined ? best.score : best.score - second.score
  // 分差 0.15 以上算很有把握；同时乘以最佳相关系数的正部，分布与任何调都不像时把握自然很低
  const confidence = clamp01(gap / 0.15) * clamp01(best.score > 0 ? best.score : 0)

  return {
    key: { tonic: best.tonic, mode: best.mode },
    confidence,
    alternatives: guesses.slice(1, 4),
  }
}

/** 两个音级之间的半音距离（0–6，环形） */
export function pitchClassDistance(a: number, b: number): number {
  const diff = Math.abs(pitchClass(a) - pitchClass(b)) % 12
  return Math.min(diff, 12 - diff)
}

/**
 * 把音高吸到允许音级里最近的那个音，返回整数 MIDI。
 * 两边一样近时往下吸（例如 C 大调里的 C# 吸到 C），这样贴调后旋律不会整体上飘。
 */
export function nearestScaleMidi(midi: number, allowedPitchClasses: readonly number[]): number {
  const base = Math.round(midi)
  if (allowedPitchClasses.length === 0) return base
  const allowed = new Set(allowedPitchClasses.map(pc => ((pc % 12) + 12) % 12))
  if (allowed.size >= 12) return base
  for (let delta = 0; delta <= 6; delta += 1) {
    if (allowed.has(pitchClass(base - delta))) return base - delta
    if (delta > 0 && allowed.has(pitchClass(base + delta))) return base + delta
  }
  return base
}

/** 贴调：把所有音符吸附到调性内的最近音级上。不改原数组。 */
export function snapNotesToScale(notes: readonly RawNote[], key: MusicalKey): RawNote[] {
  const allowed = keyPitchClasses(key)
  return notes.map(note => ({ ...note, midi: nearestScaleMidi(note.midi, allowed) }))
}

/** 整体平移若干个半音（整数）。不改原数组。 */
export function transposeNotes(notes: readonly RawNote[], semitones: number): RawNote[] {
  const shift = Math.round(semitones)
  if (shift === 0) return notes.map(note => ({ ...note }))
  return notes.map(note => ({ ...note, midi: note.midi + shift }))
}

/**
 * 从 from 调到 to 调，主音之间最省力的半音移动量，范围 -6 到 +5。
 * 例：C → G 是 +7，取更近的 -5；C → F 是 +5；C → C 是 0。
 */
export function tonicInterval(from: MusicalKey, to: MusicalKey): number {
  const fromPc = TonalNote.chroma(from.tonic)
  const toPc = TonalNote.chroma(to.tonic)
  if (typeof fromPc !== 'number' || typeof toPc !== 'number') {
    throw new Error(`无法识别的调名：${from.tonic} / ${to.tonic}`)
  }
  const diff = (((toPc - fromPc) % 12) + 12) % 12
  return (((diff + 6) % 12)) - 6
}

/**
 * 跨片段对调再贴调：按主音距离整体平移，再把差半个音的音吸到目标调音阶上。
 * 结果里调外音数量保证为 0（P2 / M3 验收 435 组）。
 */
export function fitNotesToKey(
  notes: readonly RawNote[],
  from: MusicalKey,
  songKey: MusicalKey,
): RawNote[] {
  const moved = transposeNotes(notes, tonicInterval(from, songKey))
  return snapNotesToScale(moved, songKey)
}

/** 数一数有几个音在调外（M3 验收用：必须为 0） */
export function countOutOfKey(notes: readonly RawNote[], key: MusicalKey): number {
  const allowed = new Set(keyPitchClasses(key))
  let count = 0
  for (const note of notes) {
    if (!allowed.has(pitchClass(note.midi))) count += 1
  }
  return count
}

/**
 * 八度适配：把整段旋律上下平移整数个八度，塞进乐器音域 [lowMidi, highMidi]。
 * 返回要平移的半音数（12 的整数倍）。
 *
 * - 能塞下时：在所有合法的八度平移里挑绝对值最小的（能不动就不动，宁降不升由合法性决定）。
 * - 塞不下（旋律跨度比音域还宽）：按两者中心对齐，保证旋律重心落在乐器舒服的位置。
 */
export function octaveShiftForRange(
  notes: readonly RawNote[],
  lowMidi: number,
  highMidi: number,
): number {
  if (notes.length === 0 || highMidi < lowMidi) return 0
  let lowest = Infinity
  let highest = -Infinity
  for (const note of notes) {
    const midi = Math.round(note.midi)
    if (midi < lowest) lowest = midi
    if (midi > highest) highest = midi
  }
  const minShift = lowMidi - lowest
  const maxShift = highMidi - highest
  if (minShift > maxShift) {
    const centerNotes = (lowest + highest) / 2
    const centerRange = (lowMidi + highMidi) / 2
    return 12 * Math.round((centerRange - centerNotes) / 12)
  }
  const firstOctave = Math.ceil(minShift / 12)
  const lastOctave = Math.floor(maxShift / 12)
  if (firstOctave > lastOctave) return 0
  if (firstOctave > 0) return 12 * firstOctave
  if (lastOctave < 0) return 12 * lastOctave
  return 0
}

/** 按音域适配后返回平移过的副本；不改变原数组 */
export function fitRange(
  notes: readonly RawNote[],
  lowMidi: number,
  highMidi: number,
): RawNote[] {
  return transposeNotes(notes, octaveShiftForRange(notes, lowMidi, highMidi))
}