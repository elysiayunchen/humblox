/**
 * 时间轴：轨道、片段、以及「片段展开成绝对时间的音符」。
 *
 * 这是拼歌板的数据核心，全是纯函数，不碰 DOM 也不碰 IndexedDB。
 *
 * 三个概念要分清：
 * - **录音（source）**：一次哼唱的原始音频和转出来的音符，存在录音池里，一段只有一份。
 * - **片段（clip）**：时间轴上的一块积木，指向某个录音，有自己的起点和长度。
 *   同一段录音可以变成好几块积木，摆在不同的位置。
 * - **轨道（track）**：横着一行，有自己的音色和音量。「一条轨一种乐器」，
 *   所以换音色是换轨道，不是换整首歌。
 *
 * 时间单位一律是秒，不是拍。量化要到 M3 才做，现在不假装自己有拍。
 */
import type { RawNote } from './types'

export interface TrackClip {
  id: string
  /** 指向录音池里的哪一段 */
  sourceId: string
  /** 在时间轴上的起点，秒 */
  startSec: number
  /**
   * 这块积木占多长，秒。
   * 比录音本身长就自动循环——重复的一段副歌不用复制十次，拉长就行。
   */
  durationSec: number
  /**
   * 这块积木自己的音色。不填就跟随轨道。
   *
   * 音色从「轨道」下放到「块」：用户要的是「这一块用古筝、那一块用长笛」，
   * 而不是改一块就把整条轨都换了。轨道上的音色只作为默认值。
   */
  instrumentId?: string
}

export interface Track {
  id: string
  name: string
  instrumentId: string
  /** 轨道音量，0–1 */
  gain: number
  muted: boolean
  clips: TrackClip[]
}

/** 展开时需要的录音信息。storage 那边的 ProjectSource 结构上兼容它。 */
export interface NoteSource {
  id: string
  durationSec: number
  notes: readonly RawNote[]
}

export const MIN_CLIP_SEC = 0.25

export function clipEndSec(clip: TrackClip): number {
  return clip.startSec + clip.durationSec
}

/** 这块积木实际用哪个音色：块上有就听块的，没有就跟随轨道。 */
export function clipInstrumentId(track: Track, clip: TrackClip): string {
  return clip.instrumentId ?? track.instrumentId
}

/** 整首歌有多长。空工程返回 0。 */
export function timelineDurationSec(tracks: readonly Track[]): number {
  let end = 0
  for (const track of tracks) {
    for (const clip of track.clips) {
      const clipEnd = clipEndSec(clip)
      if (clipEnd > end) end = clipEnd
    }
  }
  return end
}

/**
 * 把一块积木展开成绝对时间的音符。
 *
 * 处理三件事：
 * 1. **循环**：片段比录音长时，录音重复铺满片段。
 * 2. **截断**：跨过片段末尾的音符切短，不让它漏到下一块积木上。
 * 3. **静音**：整条轨静音就返回空数组。
 */
export function expandClipNotes(
  track: Track,
  clip: TrackClip,
  sources: ReadonlyMap<string, NoteSource>,
): RawNote[] {
  if (track.muted) return []
  const out: RawNote[] = []
  const gain = Math.min(Math.max(track.gain, 0), 1)

  if (clip.durationSec <= 0) return out
  const source = sources.get(clip.sourceId)
  if (source === undefined || source.notes.length === 0) return out
  if (source.durationSec <= 0) return out

  const clipStop = clipEndSec(clip)
  // 循环铺满：最后一遍可能只用到一半，也照样铺
  const repeats = Math.max(1, Math.ceil(clip.durationSec / source.durationSec - 1e-9))

  for (let round = 0; round < repeats; round += 1) {
    const roundStart = clip.startSec + round * source.durationSec
    if (roundStart >= clipStop) break

    for (const note of source.notes) {
      const absStart = roundStart + note.startSeconds
      if (absStart >= clipStop) continue
      if (absStart < clip.startSec) continue

      const room = clipStop - absStart
      if (room <= 0) continue

      out.push({
        startSeconds: absStart,
        durSeconds: Math.min(note.durSeconds, room),
        midi: note.midi,
        amplitude: note.amplitude * gain,
      })
    }
  }

  return out
}

/** 把一条轨道上的所有片段展开成绝对时间的音符，直接喂给播放器。 */
export function expandTrackNotes(
  track: Track,
  sources: ReadonlyMap<string, NoteSource>,
): RawNote[] {
  if (track.muted) return []
  const out: RawNote[] = []
  for (const clip of track.clips) {
    out.push(...expandClipNotes(track, clip, sources))
  }
  // 播放器按 startSeconds 排程，顺序无所谓，但排一下更利于调试
  out.sort((a, b) => a.startSeconds - b.startSeconds)
  return out
}

/**
 * 每条轨道展开后的结果，播放器照着这个逐轨调度。
 * 同一轨道里如果不同块用了不同音色，会拆成多条排程，各自带自己的音色。
 */
export interface ScheduledTrack {
  trackId: string
  instrumentId: string
  gain: number
  notes: RawNote[]
  /** 这条排程一共排了多少个音，界面上用来说「这条轨有东西」 */
  noteCount: number
}

export function scheduleTimeline(
  tracks: readonly Track[],
  sources: ReadonlyMap<string, NoteSource>,
): ScheduledTrack[] {
  const out: ScheduledTrack[] = []
  for (const track of tracks) {
    if (track.muted) continue
    const byInstrument = new Map<string, RawNote[]>()
    for (const clip of track.clips) {
      const notes = expandClipNotes(track, clip, sources)
      if (notes.length === 0) continue
      const instrumentId = clipInstrumentId(track, clip)
      const bucket = byInstrument.get(instrumentId)
      if (bucket === undefined) {
        byInstrument.set(instrumentId, notes)
      } else {
        bucket.push(...notes)
      }
    }
    for (const [instrumentId, notes] of byInstrument) {
      notes.sort((a, b) => a.startSeconds - b.startSeconds)
      out.push({
        trackId: track.id,
        instrumentId,
        gain: track.gain,
        notes,
        noteCount: notes.length,
      })
    }
  }
  return out
}

/** 拖动时吸附到这个网格（秒）。0 表示不吸附。 */
export const SNAP_SEC = 0.25

export function snapSec(value: number, grid = SNAP_SEC): number {
  if (grid <= 0) return value
  return Math.round(value / grid) * grid
}

/**
 * 往大的一侧吸附。接续片段必须用它——四舍五入会把终点往回缩，
 * 新积木就压到上一段的尾巴上了。
 */
export function snapUpSec(value: number, grid = SNAP_SEC): number {
  if (grid <= 0) return value
  return Math.ceil(value / grid - 1e-9) * grid
}

/** 片段不能拖到负数去，也不能拖出太远（内存和 DOM 都受不了）。 */
export const MAX_START_SEC = 600

export function clampStartSec(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(value, 0), MAX_START_SEC)
}

/**
 * 新录一段该放在哪儿：接在现有内容的末尾。
 * 这样「哼一句、接一句」是最顺的默认路径，想重叠再自己拖。
 */
export function nextClipStartSec(tracks: readonly Track[], gapSec = 0): number {
  const end = timelineDurationSec(tracks)
  if (end <= 0) return 0
  return snapUpSec(end + gapSec)
}

/** 轨道名：主旋律、和声、低音……按顺序给默认名字，不出现乐理词汇。 */
const TRACK_NAMES = ['主旋律', '和声', '低音', '点缀', '铺底', '节奏', '色彩', '额外']

export function defaultTrackName(index: number): string {
  return TRACK_NAMES[index] ?? `轨道 ${index + 1}`
}
