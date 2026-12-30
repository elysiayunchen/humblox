/**
 * 工程文件的导出与导入。
 *
 * 导出的是一个自包含的 JSON：工程结构 + 每段原始录音（base64）。
 * 这样换电脑、换浏览器都能继续做，不依赖 IndexedDB。
 *
 * 为什么不直接把 Blob 塞进 JSON：JSON 没有二进制类型，塞进去会变成
 * `{}`，导回来是一段空音频。base64 体积大三分之一，但换来的是
 * 「一个文件带走整首歌」，比体积重要。
 *
 * 导入是系统边界，文件可能来自任何地方，所以逐字段校验：
 * 缺字段、数字是 NaN、积木指向不存在的录音，都直接报错，
 * 不把半截脏数据塞进界面。
 */
import type { TrackClip } from '@core/timeline'
import type { Track } from '@core/timeline'
import type { SourceAnalysis } from '@core/fit'
import { keyPitchClasses, type MusicalKey } from '@core/theory'
import type { RawNote } from '@core/types'
import type { ProjectFileV2, ProjectSource } from './projectStore'

interface SourceJson extends Omit<ProjectSource, 'audio'> {
  audioBase64: string
}

interface ProjectJson {
  format: 'humblox-project'
  version: 2
  savedAt: number
  sources: SourceJson[]
  tracks: Track[]
  songKey?: MusicalKey
  groove?: number
}

const FORMAT = 'humblox-project'
const VERSION = 2

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

/** 把当前工程打包成可以下载的 JSON 文本。 */
export async function serializeProject(file: ProjectFileV2): Promise<string> {
  const sources: SourceJson[] = []
  for (const source of file.sources) {
    const { audio, ...rest } = source
    const bytes = new Uint8Array(await audio.arrayBuffer())
    sources.push({ ...rest, audioBase64: bytesToBase64(bytes) })
  }

  const payload: ProjectJson = {
    format: FORMAT,
    version: VERSION,
    savedAt: Date.now(),
    sources,
    tracks: file.tracks,
    songKey: file.songKey,
    groove: file.groove,
  }
  return JSON.stringify(payload, null, 2)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`工程文件里的${field}不是文字。`)
  return value
}

function readNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`工程文件里的${field}不是有效数字。`)
  }
  return value
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`工程文件里的${field}不是开关值。`)
  return value
}

function parseNotes(value: unknown, sourceId: string): RawNote[] {
  if (!Array.isArray(value)) throw new Error(`工程文件里「${sourceId}」的音符不是列表。`)
  return value.map((item, index) => {
    if (!isRecord(item)) {
      throw new Error(`工程文件里「${sourceId}」的第 ${index + 1} 个音符格式不对。`)
    }
    return {
      startSeconds: readNumber(item.startSeconds, `「${sourceId}」第 ${index + 1} 个音符的起点`),
      durSeconds: readNumber(item.durSeconds, `「${sourceId}」第 ${index + 1} 个音符的时长`),
      midi: readNumber(item.midi, `「${sourceId}」第 ${index + 1} 个音符的音高`),
      amplitude: readNumber(item.amplitude, `「${sourceId}」第 ${index + 1} 个音符的响度`),
    }
  })
}

function parseTranscribe(value: unknown): ProjectSource['transcribe'] {
  if (!isRecord(value)) {
    return { rawCount: 0, inferenceMs: 0, backend: 'unknown' }
  }
  return {
    rawCount: typeof value.rawCount === 'number' ? value.rawCount : 0,
    inferenceMs: typeof value.inferenceMs === 'number' ? value.inferenceMs : 0,
    backend: typeof value.backend === 'string' ? value.backend : 'unknown',
  }
}

/** 调性只认 tonal 认识的主音 + major/minor；坏值当没有，不拦整份工程 */
function parseSongKey(value: unknown): MusicalKey | undefined {
  if (!isRecord(value)) return undefined
  const tonic = value.tonic
  const mode = value.mode
  if (typeof tonic !== 'string' || (mode !== 'major' && mode !== 'minor')) return undefined
  try {
    keyPitchClasses({ tonic, mode })
  } catch {
    return undefined
  }
  return { tonic, mode }
}

function parseOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseAnalysis(value: unknown): SourceAnalysis | undefined {
  if (!isRecord(value)) return undefined
  const key = parseSongKey(value.key)
  if (key === undefined) return undefined
  const bpm = parseOptionalNumber(value.bpm)
  return {
    key,
    keyConfidence: parseOptionalNumber(value.keyConfidence) ?? 0,
    alternative: parseSongKey(value.alternative),
    bpm: bpm !== undefined && bpm > 0 ? bpm : 120,
    originSec: parseOptionalNumber(value.originSec) ?? 0,
    beatConfidence: parseOptionalNumber(value.beatConfidence) ?? 0,
  }
}

function parseSource(value: unknown): ProjectSource {
  if (!isRecord(value)) throw new Error('工程文件里有一段录音不是对象。')
  const id = readString(value.id, '录音编号')
  if (id === '') throw new Error('工程文件里有一段录音没有编号。')

  const audioBase64 = readString(value.audioBase64, `「${id}」的录音数据`)
  let audio: Blob
  try {
    const bytes = base64ToBytes(audioBase64)
    audio = new Blob([bytes], {
      type: typeof value.audioType === 'string' ? value.audioType : 'audio/webm',
    })
  } catch {
    throw new Error(`工程文件里「${id}」的录音数据坏了。`)
  }

  const name = typeof value.name === 'string' ? value.name : undefined
  const sensitivity =
    typeof value.sensitivity === 'number' && Number.isFinite(value.sensitivity)
      ? value.sensitivity
      : undefined

  return {
    id,
    name,
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now(),
    durationSec: readNumber(value.durationSec, `「${id}」的时长`),
    audio,
    audioType: typeof value.audioType === 'string' ? value.audioType : 'audio/webm',
    notes: parseNotes(value.notes, id),
    sensitivity,
    transcribe: parseTranscribe(value.transcribe),
    cleaned: typeof value.cleaned === 'boolean' ? value.cleaned : undefined,
    rawNotes: Array.isArray(value.rawNotes) ? parseNotes(value.rawNotes, `${id} 原始`) : undefined,
    analysis: parseAnalysis(value.analysis),
  }
}

function parseClip(value: unknown, sourceIds: ReadonlySet<string>): TrackClip {
  if (!isRecord(value)) throw new Error('工程文件里有一块积木不是对象。')
  const id = readString(value.id, '积木编号')
  const sourceId = readString(value.sourceId, `积木「${id}」的录音编号`)
  if (!sourceIds.has(sourceId)) {
    throw new Error(`工程文件里积木「${id}」指向的录音不存在。`)
  }
  const durationSec = readNumber(value.durationSec, `积木「${id}」的时长`)
  if (durationSec <= 0) throw new Error(`工程文件里积木「${id}」的时长必须大于 0。`)
  return {
    id,
    sourceId,
    startSec: readNumber(value.startSec, `积木「${id}」的起点`),
    durationSec,
    instrumentId: typeof value.instrumentId === 'string' ? value.instrumentId : undefined,
  }
}

function parseTrack(value: unknown, sourceIds: ReadonlySet<string>): Track {
  if (!isRecord(value)) throw new Error('工程文件里有一条轨道不是对象。')
  const id = readString(value.id, '轨道编号')
  if (!Array.isArray(value.clips)) throw new Error(`工程文件里轨道「${id}」的积木不是列表。`)
  return {
    id,
    name: readString(value.name, `轨道「${id}」的名字`),
    instrumentId: readString(value.instrumentId, `轨道「${id}」的音色`),
    gain: readNumber(value.gain, `轨道「${id}」的音量`),
    muted: readBoolean(value.muted, `轨道「${id}」的静音状态`),
    clips: value.clips.map((clip) => parseClip(clip, sourceIds)),
  }
}

/** 把导入的 JSON 文本还原成工程对象。只解析，不写库。 */
export async function parseProjectText(text: string): Promise<ProjectFileV2> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('这个文件不是工程文件（JSON 读不出来）。')
  }

  if (!isRecord(raw) || raw.format !== FORMAT) {
    throw new Error('这个文件不是亨伯的工程文件。')
  }
  if (raw.version !== VERSION) {
    throw new Error(`工程文件版本 ${String(raw.version)} 不认识，当前只支持 v${VERSION}。`)
  }
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.tracks)) {
    throw new Error('工程文件缺少录音或轨道列表。')
  }

  const sources = raw.sources.map(parseSource)
  const sourceIds = new Set(sources.map((source) => source.id))
  if (sourceIds.size !== sources.length) {
    throw new Error('工程文件里有重复的录音编号。')
  }
  const tracks = raw.tracks.map((track) => parseTrack(track, sourceIds))
  const grooveRaw = parseOptionalNumber(raw.groove)

  return {
    format: FORMAT,
    version: VERSION,
    savedAt:
      typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt) ? raw.savedAt : Date.now(),
    sources,
    tracks,
    songKey: parseSongKey(raw.songKey),
    groove: grooveRaw === undefined ? undefined : Math.min(Math.max(grooveRaw, 0), 1),
  }
}
