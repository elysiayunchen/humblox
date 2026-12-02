/**
 * 标准 MIDI 文件编码（SMF format 1）。
 *
 * 为什么要自己写：humblox 的音符本来就是「什么音、什么时候、多久」，
 * 这正是 MIDI 的原生表达。自己编码不到两百行，能保证字节结构一定对，
 * 也不用为了一个导出功能引一整个 MIDI 库。
 *
 * 两个取舍要说明：
 * - **速度固定 120 BPM**。工程里的音符是秒，MIDI 要的是拍。M3 才做节拍跟踪与量化，
 *   现在硬套一个中性速度，好处是在任何软件里打开都是同一个位置关系。
 * - **每个音色一条轨**，不是每个轨道一条。同一乐器分在两条轨上，导出后合并成一条，
 *   因为 MIDI 的通道音色是「一通道一乐器」，分轨反而会打架。
 */

/** 默认速度。120 是绝大多数软件的初始值，打开就能对上。 */
export const DEFAULT_BPM = 120
/** 每四分音符多少 tick。480 是行业常见精度。 */
export const DEFAULT_PPQ = 480

/**
 * 写音符用的通道，从 0 数。
 *
 * 跳过 9 号：General MIDI 把第 10 通道（从 1 数）固定给鼓组，
 * 乐器一多，落在上面的那条轨在别的软件里会被架子鼓弹出来。
 * humblox 一共十二种音色，跳掉一个也够用。
 */
const NOTE_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]

/** 字段名和时间轴的 RawNote 一致，可以直接传进来，不用再映射一遍。 */
export interface MidiNoteEvent {
  /** 起点，秒 */
  startSeconds: number
  /** 时长，秒 */
  durSeconds: number
  /** MIDI 音符号 */
  midi: number
  /** 力度 0–1 */
  amplitude: number
}

export interface MidiPart {
  /** 轨道名，出现在软件的轨道列表里 */
  name: string
  /** General MIDI 程序号 0–127 */
  program: number
  notes: readonly MidiNoteEvent[]
}

export interface MidiOptions {
  bpm?: number
  ppq?: number
  /** 整首的名字 */
  title?: string
}

/** 把数值写成可变长度量（MIDI 的 delta time 就是这种编码）。 */
export function encodeVlq(value: number): number[] {
  let v = Math.max(0, Math.floor(value))
  const bytes = [v & 0x7f]
  v = Math.floor(v / 128)
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80)
    v = Math.floor(v / 128)
  }
  return bytes
}

export function decodeVlq(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0
  let index = offset
  // 最多 4 字节，防御坏数据导致死循环
  for (let guard = 0; guard < 4; guard += 1) {
    const byte = bytes[index]
    if (byte === undefined) return { value, next: index }
    index += 1
    value = value * 128 + (byte & 0x7f)
    if ((byte & 0x80) === 0) break
  }
  return { value, next: index }
}

/**
 * 文本按 UTF-8 写。
 *
 * SMF 规范对文本编码没有硬性约定，但主流软件（Ableton / Logic / FL / Reaper）
 * 都按 UTF-8 读，所以中文轨道名能正常显示。早期按 ASCII 写、非 ASCII 换成问号，
 * 导出来的轨道名会全是「??」——单测就是这么抓到的。
 *
 * 长度字段是单字节（最大 127），所以按字节截断，并且不切断半个汉字。
 */
function textBytes(text: string, maxBytes = 120): number[] {
  const encoder = new TextEncoder()
  const out: number[] = []
  for (const char of text) {
    const encoded = encoder.encode(char)
    if (out.length + encoded.length > maxBytes) break
    for (const byte of encoded) out.push(byte)
  }
  return out
}

interface RawEvent {
  tick: number
  /** 同一 tick 内的顺序：note-off 必须排在 note-on 前面 */
  order: number
  bytes: number[]
}

function tickOf(sec: number, bpm: number, ppq: number): number {
  return Math.max(0, Math.round((sec * ppq * bpm) / 60))
}

function velocityOf(amplitude: number): number {
  const scaled = Math.round(Math.min(Math.max(amplitude, 0), 1) * 127)
  return Math.min(Math.max(scaled, 1), 127)
}

/**
 * 编码成 MIDI 文件。
 *
 * 第一条轨放速度与拍号（这是 format 1 的惯例），后面每种乐器一条轨。
 */
export function encodeMidi(
  parts: readonly MidiPart[],
  options: MidiOptions = {},
): Uint8Array<ArrayBuffer> {
  const bpm = options.bpm ?? DEFAULT_BPM
  const ppq = options.ppq ?? DEFAULT_PPQ
  const title = options.title ?? 'humblox'

  const tracks: number[][] = []

  /* ---------- 第一轨：速度、拍号、曲名 ---------- */
  const conductor: RawEvent[] = []
  const titleBytes = textBytes(title)
  conductor.push({
    tick: 0,
    order: 0,
    bytes: [0xff, 0x03, titleBytes.length, ...titleBytes],
  })
  // 速度：三个字节的「每四分音符多少微秒」
  const microsPerQuarter = Math.round(60_000_000 / bpm)
  conductor.push({
    tick: 0,
    order: 1,
    bytes: [
      0xff,
      0x51,
      0x03,
      (microsPerQuarter >> 16) & 0xff,
      (microsPerQuarter >> 8) & 0xff,
      microsPerQuarter & 0xff,
    ],
  })
  // 拍号 4/4
  conductor.push({ tick: 0, order: 2, bytes: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] })
  tracks.push(buildTrack(conductor))

  /* ---------- 后面每部分一条轨 ---------- */
  for (const [index, part] of parts.entries()) {
    const channel = NOTE_CHANNELS[index % NOTE_CHANNELS.length] ?? 0
    const nameBytes = textBytes(part.name)
    const events: RawEvent[] = [
      { tick: 0, order: 0, bytes: [0xff, 0x03, nameBytes.length, ...nameBytes] },
      { tick: 0, order: 1, bytes: [0xc0 | channel, part.program & 0x7f] },
    ]

    for (const note of part.notes) {
      const startTick = tickOf(note.startSeconds, bpm, ppq)
      // note-off 至少比 note-on 晚 1 tick，否则时长会被读成 0
      const endTick = Math.max(startTick + 1, tickOf(note.startSeconds + note.durSeconds, bpm, ppq))
      const pitch = Math.min(Math.max(Math.round(note.midi), 0), 127)
      const velocity = velocityOf(note.amplitude)
      events.push({ tick: startTick, order: 2, bytes: [0x90 | channel, pitch, velocity] })
      events.push({ tick: endTick, order: 0, bytes: [0x80 | channel, pitch, 0] })
    }

    tracks.push(buildTrack(events))
  }

  /* ---------- 拼文件 ---------- */
  const header = [
    ...textBytes('MThd'),
    0x00,
    0x00,
    0x00,
    0x06,
    0x00,
    0x01, // format 1
    (tracks.length >> 8) & 0xff,
    tracks.length & 0xff,
    (ppq >> 8) & 0xff,
    ppq & 0xff,
  ]

  const bytes: number[] = [...header]
  for (const track of tracks) bytes.push(...track)

  return new Uint8Array(bytes)
}

function buildTrack(events: RawEvent[]): number[] {
  events.sort((a, b) => (a.tick === b.tick ? a.order - b.order : a.tick - b.tick))

  const body: number[] = []
  let previousTick = 0
  for (const event of events) {
    body.push(...encodeVlq(event.tick - previousTick))
    body.push(...event.bytes)
    previousTick = event.tick
  }
  // 轨道结束标记
  body.push(0x00, 0xff, 0x2f, 0x00)

  return [...textBytes('MTrk'), (body.length >> 24) & 0xff, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff, ...body]
}

/* ---------- 读回来，测试与排查用 ---------- */

export interface ParsedMidiNote {
  startSec: number
  durSec: number
  midi: number
  velocity: number
  channel: number
}

export interface ParsedMidiTrack {
  name: string
  program: number | null
  notes: ParsedMidiNote[]
}

export interface ParsedMidi {
  format: number
  ppq: number
  bpm: number
  tracks: ParsedMidiTrack[]
}

/**
 * 最小可用的 MIDI 解析器：只解我们自己写出来的那几类事件。
 * 不是通用库，够用来验证导出结果即可。
 */
export function readMidi(bytes: Uint8Array): ParsedMidi {
  const readUint16 = (offset: number): number => ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
  const readUint32 = (offset: number): number =>
    ((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)

  if (String.fromCharCode(...bytes.slice(0, 4)) !== 'MThd') {
    throw new Error('不是 MIDI 文件：缺少 MThd')
  }
  const headerLength = readUint32(4)
  const format = readUint16(8)
  const trackCount = readUint16(10)
  const ppq = readUint16(12)

  const tracks: ParsedMidiTrack[] = []
  let bpm = DEFAULT_BPM
  let offset = 8 + headerLength

  for (let t = 0; t < trackCount; t += 1) {
    if (String.fromCharCode(...bytes.slice(offset, offset + 4)) !== 'MTrk') break
    const length = readUint32(offset + 4)
    const end = offset + 8 + length
    let cursor = offset + 8
    let tick = 0
    let runningStatus = 0

    const track: ParsedMidiTrack = { name: '', program: null, notes: [] }
    /** 还没关掉的音：key = channel * 128 + pitch */
    const open = new Map<number, { tick: number; velocity: number }>()

    while (cursor < end) {
      const delta = decodeVlq(bytes, cursor)
      tick += delta.value
      cursor = delta.next
      const first = bytes[cursor]
      if (first === undefined) break

      let status = first
      if (status < 0x80) {
        // 运行状态：沿用上一个 status，数据字节不前进
        status = runningStatus
      } else {
        cursor += 1
        if (status < 0xf0) runningStatus = status
      }

      if (status === 0xff) {
        const type = bytes[cursor] ?? 0
        const lengthByte = bytes[cursor + 1] ?? 0
        const dataStart = cursor + 2
        if (type === 0x03) {
          track.name = new TextDecoder('utf-8').decode(
            bytes.slice(dataStart, dataStart + lengthByte),
          )
        }
        if (type === 0x51 && lengthByte === 3) {
          const micros =
            ((bytes[dataStart] ?? 0) << 16) |
            ((bytes[dataStart + 1] ?? 0) << 8) |
            (bytes[dataStart + 2] ?? 0)
          if (micros > 0) bpm = Math.round(60_000_000 / micros)
        }
        cursor = dataStart + lengthByte
        if (type === 0x2f) break
        continue
      }

      const kind = status & 0xf0
      const channel = status & 0x0f
      if (kind === 0xc0) {
        track.program = bytes[cursor] ?? null
        cursor += 1
        continue
      }
      const pitch = bytes[cursor] ?? 0
      const velocity = bytes[cursor + 1] ?? 0
      cursor += 2

      const key = channel * 128 + pitch
      if (kind === 0x90 && velocity > 0) {
        open.set(key, { tick, velocity })
      } else if (kind === 0x80 || (kind === 0x90 && velocity === 0)) {
        const started = open.get(key)
        if (started !== undefined) {
          open.delete(key)
          track.notes.push({
            startSec: (started.tick * 60) / (ppq * bpm),
            durSec: ((tick - started.tick) * 60) / (ppq * bpm),
            midi: pitch,
            velocity: started.velocity,
            channel,
          })
        }
      }
    }

    tracks.push(track)
    offset = end
  }

  return { format, ppq, bpm, tracks }
}
