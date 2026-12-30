/**
 * 工程文件格式 v2。
 *
 * v1 是「一串录音」，一次哼唱就是一段，彼此之间没有位置关系。
 * v2 把它拆成两层，这是拼歌板的前提：
 *
 * - **录音池 sources**：原始音频和转出来的音符，一段只存一份。P5「原声永存」落在这里。
 * - **轨道 tracks**：横着一行，有自己的音色、音量、静音，里面摆着若干片段。
 *
 * 片段（clip）只是指向录音池的一个引用 + 在时间轴上的位置和长度。
 * 所以同一段录音可以变成好几块积木摆在不同位置、甚至拉长循环——
 * 音频不会因此多存一份。
 *
 * 音色属于轨道而不是单段录音：这是「一条轨一种乐器」的专业做法，
 * 用户要能拿钢琴弹主旋律、同时用贝斯铺低音。
 */
import { defaultTrackName, snapUpSec, type Track, type TrackClip } from '@core/timeline'
import type { SourceAnalysis } from '@core/fit'
import type { MusicalKey } from '@core/theory'
import type { RawNote } from '@core/types'
import { DEFAULT_INSTRUMENT_ID } from '@audio/instruments'
import { PROJECT_STORE, withStore } from './db'

/** 录音池里的一段。原始录音永不覆盖，转谱结果只是它的一种解释。 */
export interface ProjectSource {
  id: string
  /** 用户起的名。不填就按它在片段架里的顺序显示「片段 N」 */
  name?: string
  createdAt: number
  /** 录音时长，秒 */
  durationSec: number
  /** 原始录音 */
  audio: Blob
  audioType: string
  /** 转谱结果，单位秒 */
  notes: RawNote[]
  /** 转谱时的灵敏度 0–1 */
  sensitivity?: number
  /** 转谱当时的引擎信息，方便复现和排查 */
  transcribe: {
    rawCount: number
    inferenceMs: number
    backend: string
  }
  /**
   * 这段音符是从「深度清洗」之后的人声轨上重新转出来的。
   * 原始 audio 字段仍然是最早那一版录音，一个字节都没动（P5：原声永存）。
   */
  cleaned?: boolean
  /**
   * 转谱刚出来的原始音符（M3）。source.notes 是贴调、量化之后的当前呈现；
   * 换调式、拖「整齐 / 自然」滑杆时都从 rawNotes 重算，不叠着改。
   * 老数据没有这个字段，就按 notes 本身当原始。
   */
  rawNotes?: RawNote[]
  /** 这段录音自己的调性与速度分析（M3，analyzeSource 的结果） */
  analysis?: SourceAnalysis
}

export interface ProjectFileV2 {
  format: 'humblox-project'
  version: 2
  savedAt: number
  sources: ProjectSource[]
  tracks: Track[]
  /** 整首歌的调（界面上叫「明亮 / 忧郁」，M3）。缺省时由第一段录音的分析推导 */
  songKey?: MusicalKey
  /** 「整齐 / 自然」滑杆 0–1（M3，默认 0 自然） */
  groove?: number
}

/** v1 的老结构，只用来迁移。 */
interface ProjectFileV1 {
  format: 'humblox-project'
  version: 1
  savedAt: number
  clips: Array<{
    id: string
    createdAt: number
    durationSec: number
    audio: Blob
    audioType: string
    notes: RawNote[]
    sensitivity?: number
    instrumentId?: string
    transcribe: { rawCount: number; inferenceMs: number; backend: string }
  }>
}

const PROJECT_KEY = 'current'
const FORMAT = 'humblox-project'
const VERSION = 2

export function emptyProject(): ProjectFileV2 {
  return { format: FORMAT, version: VERSION, savedAt: Date.now(), sources: [], tracks: [] }
}

/**
 * v1 升级到 v2：每段录音变成一块积木，依次排在时间轴上，各自一条轨。
 * 老数据里没有位置概念，依次排开是最不意外的默认。
 */
function migrateV1(old: ProjectFileV1): ProjectFileV2 {
  const sources: ProjectSource[] = []
  const tracks: Track[] = []
  let cursor = 0

  for (const [index, clip] of old.clips.entries()) {
    sources.push({
      id: clip.id,
      createdAt: clip.createdAt,
      durationSec: clip.durationSec,
      audio: clip.audio,
      audioType: clip.audioType,
      notes: clip.notes,
      sensitivity: clip.sensitivity,
      transcribe: clip.transcribe,
    })
    tracks.push({
      id: `track-${clip.id}`,
      name: defaultTrackName(index),
      instrumentId: clip.instrumentId ?? DEFAULT_INSTRUMENT_ID,
      gain: 1,
      muted: false,
      clips: [
        {
          id: `clip-${clip.id}`,
          sourceId: clip.id,
          startSec: cursor,
          durationSec: clip.durationSec,
        },
      ],
    })
    cursor = snapUpSec(cursor + clip.durationSec)
  }

  return { format: FORMAT, version: VERSION, savedAt: Date.now(), sources, tracks }
}

export async function loadProject(): Promise<ProjectFileV2 | null> {
  const stored = await withStore<ProjectFileV1 | ProjectFileV2>(PROJECT_STORE, 'readonly', (store) =>
    store.get(PROJECT_KEY),
  )
  if (stored === undefined || stored === null) return null
  if (stored.format !== FORMAT) return null

  if (stored.version === 2) {
    const file = stored as ProjectFileV2
    if (!Array.isArray(file.sources) || !Array.isArray(file.tracks)) return null
    return file
  }

  if (stored.version === 1) {
    const file = stored as ProjectFileV1
    if (!Array.isArray(file.clips)) return null
    const migrated = migrateV1(file)
    await saveProject(migrated)
    return migrated
  }

  // 版本认不出来就当作没有，不把半截脏数据塞进界面
  return null
}

export async function saveProject(file: ProjectFileV2): Promise<void> {
  await withStore(PROJECT_STORE, 'readwrite', (store) => {
    store.put({ ...file, savedAt: Date.now() }, PROJECT_KEY)
  })
}

/** 读-改-写。所有变更都走它，避免多处各自拼装工程对象。 */
async function mutate(
  change: (current: ProjectFileV2) => ProjectFileV2,
): Promise<ProjectFileV2> {
  const current = (await loadProject()) ?? emptyProject()
  const next = change(current)
  const withStamp: ProjectFileV2 = { ...next, savedAt: Date.now() }
  await saveProject(withStamp)
  return withStamp
}

/* ---------- 录音池 ---------- */

export async function addSource(source: ProjectSource): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    sources: [...current.sources.filter((item) => item.id !== source.id), source],
  }))
}

export async function updateSource(
  id: string,
  patch: Partial<Omit<ProjectSource, 'id'>>,
): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    sources: current.sources.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  }))
}

/** 删录音会连带删掉所有引用它的片段——不然时间轴上会留下指向空气的积木。 */
export async function removeSource(id: string): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    sources: current.sources.filter((item) => item.id !== id),
    tracks: current.tracks.map((track) => ({
      ...track,
      clips: track.clips.filter((clip) => clip.sourceId !== id),
    })),
  }))
}

/* ---------- 轨道 ---------- */

export async function addTrack(track: Track): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: [...current.tracks, track],
  }))
}

export async function updateTrack(
  id: string,
  patch: Partial<Omit<Track, 'id' | 'clips'>>,
): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks.map((track) => (track.id === id ? { ...track, ...patch } : track)),
  }))
}

export async function removeTrack(id: string): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks.filter((track) => track.id !== id),
  }))
}

/** 轨道挪位置（上下换顺序）。 */
export async function moveTrack(id: string, direction: -1 | 1): Promise<ProjectFileV2> {
  return mutate((current) => {
    const index = current.tracks.findIndex((track) => track.id === id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= current.tracks.length) return current
    const tracks = [...current.tracks]
    const [picked] = tracks.splice(index, 1)
    if (picked === undefined) return current
    tracks.splice(target, 0, picked)
    return { ...current, tracks }
  })
}

/* ---------- 片段 ---------- */

export async function addClip(trackId: string, clip: TrackClip): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks.map((track) =>
      track.id === trackId ? { ...track, clips: [...track.clips, clip] } : track,
    ),
  }))
}

export async function updateClip(
  trackId: string,
  clipId: string,
  patch: Partial<Omit<TrackClip, 'id' | 'sourceId'>>,
): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks.map((track) =>
      track.id === trackId
        ? {
            ...track,
            clips: track.clips.map((clip) =>
              clip.id === clipId ? { ...clip, ...patch } : clip,
            ),
          }
        : track,
    ),
  }))
}

/**
 * 删片段。顺手清掉因此变空的轨道——
 * 这里的轨道只由「录一段」产生，空轨道没有任何用处，
 * 留着只会让时间轴上挂一行看不见内容的空壳。
 */
export async function removeClip(trackId: string, clipId: string): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks
      .map((track) =>
        track.id === trackId
          ? { ...track, clips: track.clips.filter((clip) => clip.id !== clipId) }
          : track,
      )
      .filter((track) => track.clips.length > 0),
  }))
}

/** 在同一个位置复制一块积木，偏移一点免得完全叠住看不出来。 */
export async function duplicateClip(trackId: string, clipId: string): Promise<ProjectFileV2> {
  return mutate((current) => ({
    ...current,
    tracks: current.tracks.map((track) => {
      if (track.id !== trackId) return track
      const found = track.clips.find((clip) => clip.id === clipId)
      if (found === undefined) return track
      const copy: TrackClip = {
        ...found,
        id: crypto.randomUUID(),
        startSec: found.startSec + found.durationSec,
      }
      return { ...track, clips: [...track.clips, copy] }
    }),
  }))
}

export async function clearProject(): Promise<void> {
  await withStore(PROJECT_STORE, 'readwrite', (store) => {
    store.delete(PROJECT_KEY)
  })
}

/* ---------- 最常用的一步：录完就把积木摆上时间轴 ---------- */

export interface AppendOptions {
  /** 摆到哪条轨。不给就新建一条 */
  trackId?: string
  /** 起点秒。不给就接在现有内容末尾 */
  startSec?: number
  /** 新建轨道时用什么音色 */
  instrumentId?: string
}

/**
 * 加录音 + 摆积木，一次做完。
 *
 * 这是「哼一句、接一句」的默认路径：新录音落到末尾，新建一条轨。
 * 想把新录音塞进已有轨道，传 trackId 就行。
 */
export async function appendSource(
  source: ProjectSource,
  options: AppendOptions = {},
): Promise<ProjectFileV2> {
  return mutate((current) => {
    const withSource: ProjectFileV2 = {
      ...current,
      sources: [...current.sources.filter((item) => item.id !== source.id), source],
    }

    const targetId = options.trackId
    if (targetId !== undefined) {
      const exists = withSource.tracks.some((track) => track.id === targetId)
      if (exists) {
        return {
          ...withSource,
          tracks: withSource.tracks.map((track) =>
            track.id === targetId
              ? {
                  ...track,
                  clips: [
                    ...track.clips,
                    {
                      id: crypto.randomUUID(),
                      sourceId: source.id,
                      startSec: options.startSec ?? startOfTimeline(withSource.tracks),
                      durationSec: source.durationSec,
                      instrumentId: options.instrumentId,
                    },
                  ],
                }
              : track,
          ),
        }
      }
    }

    const startSec = options.startSec ?? nextStart(withSource.tracks)
    const instrumentId = options.instrumentId ?? DEFAULT_INSTRUMENT_ID
    const track: Track = {
      id: crypto.randomUUID(),
      name: defaultTrackName(withSource.tracks.length),
      instrumentId,
      gain: 1,
      muted: false,
      clips: [
        {
          id: crypto.randomUUID(),
          sourceId: source.id,
          startSec,
          durationSec: source.durationSec,
          instrumentId,
        },
      ],
    }
    return { ...withSource, tracks: [...withSource.tracks, track] }
  })
}

function nextStart(tracks: readonly Track[]): number {
  let end = 0
  for (const track of tracks) {
    for (const clip of track.clips) {
      const clipEnd = clip.startSec + clip.durationSec
      if (clipEnd > end) end = clipEnd
    }
  }
  return end <= 0 ? 0 : snapUpSec(end)
}

function startOfTimeline(tracks: readonly Track[]): number {
  return nextStart(tracks)
}

/** 找某个录音被摆在哪条轨道上。SingPage 换音色时要用它。 */
export function findTrackBySource(
  file: ProjectFileV2 | null,
  sourceId: string,
): Track | undefined {
  if (file === null) return undefined
  return file.tracks.find((track) => track.clips.some((clip) => clip.sourceId === sourceId))
}


/* ---------- 给时间轴用的视图 ---------- */

export function sourceMap(sources: readonly ProjectSource[]): Map<string, ProjectSource> {
  return new Map(sources.map((item) => [item.id, item]))
}

/** 工程里有几块积木，底部那句「工程 N 段」用它。 */
export function countClips(file: ProjectFileV2 | null): number {
  if (file === null) return 0
  return file.tracks.reduce((sum, track) => sum + track.clips.length, 0)
}
