/**
 * 乐器音色。
 *
 * 用 FluidR3_GM 的 MIDI.js soundfont（gleitz/midi-js-soundfonts）：每个乐器一个
 * js 文件，里面塞满 `"音名": "data:audio/ogg;base64,..."`。单个 2–3.5 MB，
 * 十二种合计约 29 MB，所以：
 *
 * - **按需加载**：只有真的要用某个乐器才下载，下载过就常驻内存。
 * - **不阻塞首屏**：默认只预置钢琴，其余等用户切换时才拉。
 * - **变调靠 playbackRate**：文件里每个半音都有采样，实际几乎不需要变调；
 *   Basic Pitch 输出带小数音分时，才用最近的采样微调，最大半个半音。
 *
 * 音色文件由 scripts/fetch-instruments.mjs 取到 public/instruments/。
 */
import type { RawNote } from '@core/types'

/** 十二种音色，对应 PLAN 6.7 的心情映射。 */
export interface InstrumentDef {
  id: string
  name: string
  /** 心情分组，界面上按这个归类，不按音色学名 */
  mood: string
  /**
   * General MIDI 程序号（0–127）。
   * 导出 MIDI 时写进去，别的软件才会用同一种乐器演奏——
   * 不然打开就是一片钢琴音。
   */
  gmProgram: number
}

export const INSTRUMENTS: readonly InstrumentDef[] = [
  { id: 'acoustic_grand_piano', name: '钢琴', mood: '温柔', gmProgram: 0 },
  { id: 'orchestral_harp', name: '竖琴', mood: '温柔', gmProgram: 46 },
  { id: 'acoustic_guitar_steel', name: '木吉他', mood: '清新', gmProgram: 25 },
  { id: 'electric_guitar_clean', name: '电吉他', mood: '热血', gmProgram: 27 },
  { id: 'brass_section', name: '铜管', mood: '热血', gmProgram: 61 },
  { id: 'string_ensemble_1', name: '弦乐', mood: '忧郁', gmProgram: 48 },
  { id: 'electric_piano_1', name: '电钢琴', mood: '忧郁', gmProgram: 4 },
  { id: 'music_box', name: '音乐盒', mood: '空灵', gmProgram: 10 },
  { id: 'pad_2_warm', name: '合成器', mood: '空灵', gmProgram: 89 },
  { id: 'flute', name: '长笛', mood: '国风', gmProgram: 73 },
  { id: 'koto', name: '古筝', mood: '国风', gmProgram: 107 },
  { id: 'acoustic_bass', name: '贝斯', mood: '低音', gmProgram: 32 },
]

export const DEFAULT_INSTRUMENT_ID = 'acoustic_grand_piano'

export function findInstrument(id: string): InstrumentDef | undefined {
  return INSTRUMENTS.find((item) => item.id === id)
}

const SAMPLE_FILE_REGEX =
  /"([A-G](?:#|b)?-?\d+)":\s*"data:audio\/[a-z0-9]+;base64,([A-Za-z0-9+/=]+)"/g

/**
 * FluidR3_GM 的文件里黑键写作降号（Bb0、Db1…），不是升号。
 * 只认升号会丢掉 36 个采样，黑键只能靠邻近的白键变调，音准和音色都会差一截。
 */
const PITCH_CLASS: Readonly<Record<string, number>> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
}

export type SamplePool = Array<[number, AudioBuffer]>

export interface InstrumentPlayback {
  stop: () => void
  /** 音色加载并排程完成，失败时 reject */
  ready: Promise<void>
  /** 音色是否已经在内存里（判断要不要提示「首次加载」） */
  cached: boolean
}

const cache = new Map<string, SamplePool>()
const loading = new Map<string, Promise<SamplePool>>()

let sharedContext: AudioContext | null = null

function getContext(): AudioContext {
  if (sharedContext === null) {
    sharedContext = new AudioContext()
  }
  return sharedContext
}

/**
 * 给多轨调度用。多条轨道必须在同一个 AudioContext 上排程才能对齐，
 * 各自 new 一个会有几十毫秒的相位差，听感上是「糊」。
 */
export function audioContext(): AudioContext {
  const ctx = getContext()
  void ctx.resume()
  return ctx
}

/** 音名转 MIDI。C4 = 60，A4 = 69；降号（Bb）与升号（A#）都认。 */
function noteNameToMidi(name: string): number | null {
  const match = /^([A-G](?:#|b)?)(-?\d+)$/.exec(name)
  if (match === null) return null
  const pitch = match[1] ?? ''
  const octave = Number(match[2] ?? '0')
  const index = PITCH_CLASS[pitch]
  if (index === undefined) return null
  return index + (octave + 1) * 12
}

async function decodeBase64(ctx: AudioContext, base64: string): Promise<AudioBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return ctx.decodeAudioData(bytes.buffer)
}

/** 把 soundfont 的 js 文本解析成「MIDI → 采样」的有序数组。纯函数，可单测。 */
export function parseSoundfontText(text: string): Array<{ midi: number; base64: string }> {
  const found: Array<{ midi: number; base64: string }> = []
  SAMPLE_FILE_REGEX.lastIndex = 0
  let match = SAMPLE_FILE_REGEX.exec(text)
  while (match !== null) {
    const midi = noteNameToMidi(match[1] ?? '')
    const base64 = match[2]
    if (midi !== null && base64 !== undefined) {
      found.push({ midi, base64 })
    }
    match = SAMPLE_FILE_REGEX.exec(text)
  }
  found.sort((a, b) => a.midi - b.midi)
  return found
}

export function isInstrumentLoaded(id: string): boolean {
  return cache.has(id)
}

function soundfontUrl(id: string): string {
  return new URL(`instruments/${id}.js`, document.baseURI).href
}

/**
 * 加载并解码某个乐器的全部采样。重复调用复用同一个 Promise，
 * 失败时把 loading 表里的条目清掉，下次还能重试。
 */
export function loadInstrument(
  id: string,
  onProgress?: (ratio: number) => void,
): Promise<SamplePool> {
  const cached = cache.get(id)
  if (cached !== undefined) return Promise.resolve(cached)

  const pending = loading.get(id)
  if (pending !== undefined) return pending

  const task = (async (): Promise<SamplePool> => {
    const ctx = getContext()
    const response = await fetch(soundfontUrl(id))
    if (!response.ok) {
      throw new Error(`音色「${findInstrument(id)?.name ?? id}」加载失败（HTTP ${response.status}）`)
    }
    const text = await response.text()
    const entries = parseSoundfontText(text)
    if (entries.length === 0) {
      throw new Error(`音色「${findInstrument(id)?.name ?? id}」文件里没解析出采样`)
    }

    const decoded: SamplePool = []
    for (const [index, entry] of entries.entries()) {
      decoded.push([entry.midi, await decodeBase64(ctx, entry.base64)])
      onProgress?.((index + 1) / entries.length)
    }
    const pool = decoded.sort((a, b) => a[0] - b[0])
    cache.set(id, pool)
    loading.delete(id)
    return pool
  })().catch((error: unknown) => {
    loading.delete(id)
    throw error instanceof Error ? error : new Error(String(error))
  })

  loading.set(id, task)
  return task
}

/** 找离目标音高最近的采样。文件里每个半音一个，只有小数音分才会差一点。 */
function nearestSample(pool: SamplePool, midi: number): [number, AudioBuffer] {
  let best = pool[0]!
  let bestDistance = Math.abs(best[0] - midi)
  for (const entry of pool) {
    const distance = Math.abs(entry[0] - midi)
    if (distance < bestDistance) {
      best = entry
      bestDistance = distance
    }
  }
  return best
}

export interface PlayOptions {
  instrumentId?: string
  /** 总音量 0–1 */
  volume?: number
  /**
   * 绝对起点（AudioContext 时间轴上的时刻）。
   * 多轨播放时由调度器统一算一次传进来，保证各轨对齐；
   * 不传就按「现在 + 80ms」走，单轨播放够用。
   */
  startAtCtxSec?: number
}

/**
 * 用指定乐器弹一段音符。音色没加载完就返回，内部等加载完再排程；
 * 调 stop() 可以随时取消。
 */
export function playInstrument(
  notes: readonly RawNote[],
  options: PlayOptions = {},
): InstrumentPlayback {
  const instrumentId = options.instrumentId ?? DEFAULT_INSTRUMENT_ID
  const volume = options.volume ?? 0.55
  const ctx = getContext()
  void ctx.resume()

  let stopped = false
  let sources: AudioBufferSourceNode[] = []

  const ready = loadInstrument(instrumentId)
    .then((pool) => {
      if (stopped) return
      // 调度器给的绝对起点如果已经过期（音色加载太久），退回「现在 + 80ms」，
      // 不然整段会被塞到已经过去的时间点上，听起来是半截
      const requested = options.startAtCtxSec
      const startAt =
        requested !== undefined && requested > ctx.currentTime + 0.01
          ? requested
          : ctx.currentTime + 0.08
      for (const note of notes) {
        const [sampleMidi, buffer] = nearestSample(pool, note.midi)
        const source = ctx.createBufferSource()
        source.buffer = buffer
        source.playbackRate.value = 2 ** ((note.midi - sampleMidi) / 12)

        // 采样自带衰减，这里只补一个极短起音，避免爆音
        const gain = ctx.createGain()
        const peak = Math.min(note.amplitude + 0.35, 1) * volume
        gain.gain.setValueAtTime(0, startAt + note.startSeconds)
        gain.gain.linearRampToValueAtTime(peak, startAt + note.startSeconds + 0.008)

        source.connect(gain)
        gain.connect(ctx.destination)
        source.start(startAt + note.startSeconds)
        source.stop(startAt + note.startSeconds + Math.max(note.durSeconds, 0.12) + 0.4)
        sources.push(source)
      }
    })
    .catch((error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error))
    })

  return {
    cached: cache.has(instrumentId),
    ready,
    stop: () => {
      stopped = true
      for (const source of sources) {
        try {
          source.stop()
        } catch {
          // 已经停过的再 stop 会抛，忽略
        }
        source.disconnect()
      }
      sources = []
    },
  }
}
