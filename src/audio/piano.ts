/**
 * 钢琴音色。
 *
 * 用 FluidR3_GM 的 acoustic_grand_piano 采样（gleitz/midi-js-soundfonts）。
 * 文件是 MIDI.js 的 soundfont 格式：一个 js 里塞满 `"音名": "data:audio/ogg;base64,..."`。
 *
 * 2.6 MB 不适合进首屏，所以懒加载——真要听的时候才拉，拉过就缓存。
 * 播放靠改 playbackRate 把最近的采样挪到目标音高，误差最多一个半音，
 * 钢琴听不太出来。
 */
import type { RawNote } from '@core/types'

const SOUNDFONT_URL = 'instruments/piano-soundfont.js'
const SAMPLE_FILE_REGEX =
  /"([A-G]#?-?\d+)":\s*"data:audio\/[a-z0-9]+;base64,([A-Za-z0-9+/=]+)"/g
const SEMITONES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

export interface PianoPlayback {
  /** 立即静音 */
  stop: () => void
  /** 采样加载并排程完成。失败时 reject */
  ready: Promise<void>
  /** 采样是否已经缓存过（判断要不要提示"首次加载"） */
  cached: boolean
}

let samples: Array<[number, AudioBuffer]> | null = null
let loadingPromise: Promise<Array<[number, AudioBuffer]>> | null = null
let sharedContext: AudioContext | null = null

function getContext(): AudioContext {
  if (sharedContext === null) {
    sharedContext = new AudioContext()
  }
  return sharedContext
}

/** 音名转 MIDI。C4 = 60，A4 = 69。 */
function noteNameToMidi(name: string): number | null {
  const match = /^([A-G]#?)(-?\d+)$/.exec(name)
  if (match === null) return null
  const pitch = match[1] ?? ''
  const octave = Number(match[2] ?? '0')
  const index = SEMITONES.indexOf(pitch)
  if (index < 0) return null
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

/** 把 soundfont 的 js 文本解析成「MIDI → 采样」的有序数组。 */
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

export function isPianoLoaded(): boolean {
  return samples !== null
}

/** 懒加载并解码全部采样。重复调用复用同一个 Promise。 */
export function loadPianoSamples(
  onProgress?: (ratio: number) => void,
): Promise<Array<[number, AudioBuffer]>> {
  if (samples !== null) return Promise.resolve(samples)
  if (loadingPromise !== null) return loadingPromise

  loadingPromise = (async () => {
    const ctx = getContext()
    const url = new URL(SOUNDFONT_URL, document.baseURI).href
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`钢琴音色加载失败（HTTP ${response.status}）`)
    }
    const text = await response.text()
    const entries = parseSoundfontText(text)
    if (entries.length === 0) {
      throw new Error('钢琴音色文件里没解析出任何采样')
    }

    const decoded: Array<[number, AudioBuffer]> = []
    for (const [index, entry] of entries.entries()) {
      decoded.push([entry.midi, await decodeBase64(ctx, entry.base64)])
      onProgress?.((index + 1) / entries.length)
    }
    samples = decoded.sort((a, b) => a[0] - b[0])
    return samples
  })()

  return loadingPromise
}

/** 找离目标音高最近的采样。钢琴采样每三个半音一个，误差最多 1.5 个半音。 */
function nearestSample(pool: Array<[number, AudioBuffer]>, midi: number): [number, AudioBuffer] {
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

/**
 * 用钢琴弹一段音符。
 * 采样没加载完就返回，内部等加载完成后再排程；调 stop() 可以随时取消。
 */
export function playPiano(notes: readonly RawNote[], volume = 0.55): PianoPlayback {
  const ctx = getContext()
  void ctx.resume()

  let stopped = false
  let sources: AudioBufferSourceNode[] = []

  const ready = loadPianoSamples()
    .then((pool) => {
      if (stopped) return
      const startAt = ctx.currentTime + 0.08
      for (const note of notes) {
        const [sampleMidi, buffer] = nearestSample(pool, note.midi)
        const source = ctx.createBufferSource()
        source.buffer = buffer
        source.playbackRate.value = 2 ** ((note.midi - sampleMidi) / 12)

        // 采样本身带钢琴衰减，这里只补一个极短的起音，避免爆音
        const gain = ctx.createGain()
        const peak = Math.min(note.amplitude + 0.35, 1) * volume
        gain.gain.setValueAtTime(0, startAt + note.startSeconds)
        gain.gain.linearRampToValueAtTime(peak, startAt + note.startSeconds + 0.008)

        source.connect(gain)
        gain.connect(ctx.destination)
        source.start(startAt + note.startSeconds)
        source.stop(
          startAt + note.startSeconds + Math.max(note.durSeconds, 0.12) + 0.4,
        )
        sources.push(source)
      }
    })
    .catch((error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error))
    })

  return {
    cached: samples !== null,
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
