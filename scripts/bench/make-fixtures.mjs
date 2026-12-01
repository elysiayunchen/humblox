/**
 * 合成转谱测试用的「假哼唱」。
 *
 * 真人录音没法进版本库（体积、隐私、可重复性），所以先用合成音替代：
 * 基频带谐波、轻微颤音、气声与包络，形状接近人声哼唱，但音高完全已知——
 * 这样断言就能写死。
 *
 * 用法：node scripts/bench/make-fixtures.mjs
 * 输出：tests/fixtures/synth/*.wav
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/synth')

/** 12 平均律，A4 = 440 Hz。 */
function midiToHz(midi) {
  return 440 * 2 ** ((midi - 69) / 12)
}

/** 人声形状的包络：快起、微降、稳住、缓收。x 是 0 到 1 的进度。 */
function envelope(x) {
  const attack = 0.04
  const decay = 0.12
  const release = 0.14
  if (x < attack) return x / attack
  if (x < attack + decay) return 1 - 0.18 * ((x - attack) / decay)
  if (x > 1 - release) return 0.82 * ((1 - x) / release)
  return 0.82
}

/** 16-bit PCM 单声道 WAV。 */
function writeWav(samples, sampleRate, filePath) {
  const dataBytes = samples.length * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataBytes, 40)

  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
  }
  writeFileSync(filePath, buffer)
}

/**
 * @param {Array<{ midi: number, beats: number }>} melody
 * @param {{ bpm: number, sampleRate: number, gain?: number, vibratoCents?: number }} options
 */
function synthesize(melody, options) {
  const { bpm, sampleRate, gain = 0.55, vibratoCents = 12 } = options
  const secPerBeat = 60 / bpm
  const noteGapSec = 0.05
  const tailSec = 0.4
  const totalBeats = melody.reduce((sum, note) => sum + note.beats, 0)
  const totalSamples = Math.ceil((totalBeats * secPerBeat + tailSec) * sampleRate)
  const out = new Float32Array(totalSamples)

  let cursorBeat = 0
  for (const note of melody) {
    const durSec = Math.max(note.beats * secPerBeat - noteGapSec, 0.08)
    const startSample = Math.round(cursorBeat * secPerBeat * sampleRate)
    const durSamples = Math.round(durSec * sampleRate)
    const baseHz = midiToHz(note.midi)

    let phase = 0
    for (let i = 0; i < durSamples; i += 1) {
      const x = i / durSamples
      const t = i / sampleRate
      // 颤音用累积相位，避免频率调制造成相位跳变
      const vib = 2 ** ((vibratoCents / 1200) * Math.sin(2 * Math.PI * 5.4 * t))
      phase += (2 * Math.PI * baseHz * vib) / sampleRate

      // 前四个谐波，振幅递减，接近人声的频谱倾斜
      const tone =
        Math.sin(phase) +
        0.36 * Math.sin(2 * phase) +
        0.17 * Math.sin(3 * phase) +
        0.08 * Math.sin(4 * phase)

      const breath = (Math.random() * 2 - 1) * 0.015
      const index = startSample + i
      if (index < totalSamples) {
        out[index] += (tone * 0.42 + breath) * envelope(x) * gain
      }
    }
    cursorBeat += note.beats
  }

  return { samples: out, durationSec: totalSamples / sampleRate }
}

const quarter = 1
const eighth = 0.5

const fixtures = [
  {
    // 小星星第一句：C C G G A A G
    name: 'twinkle-22050.wav',
    sampleRate: 22050,
    bpm: 100,
    melody: [
      { midi: 60, beats: quarter },
      { midi: 60, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 69, beats: quarter },
      { midi: 69, beats: quarter },
      { midi: 67, beats: quarter * 2 },
    ],
  },
  {
    // 同一段旋律换个采样率，用来验证重采样路径
    name: 'twinkle-44100.wav',
    sampleRate: 44100,
    bpm: 100,
    melody: [
      { midi: 60, beats: quarter },
      { midi: 60, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 69, beats: quarter },
      { midi: 69, beats: quarter },
      { midi: 67, beats: quarter * 2 },
    ],
  },
  {
    // 一个八度的琶音，考音程与高音区
    name: 'arpeggio-22050.wav',
    sampleRate: 22050,
    bpm: 96,
    melody: [
      { midi: 60, beats: quarter },
      { midi: 64, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 72, beats: quarter },
      { midi: 67, beats: quarter },
      { midi: 64, beats: quarter },
    ],
  },
  {
    // 附点与短音混合，考节奏切分
    name: 'syncopation-22050.wav',
    sampleRate: 22050,
    bpm: 108,
    melody: [
      { midi: 62, beats: eighth },
      { midi: 65, beats: eighth },
      { midi: 69, beats: quarter },
      { midi: 67, beats: eighth },
      { midi: 65, beats: eighth },
      { midi: 62, beats: quarter * 2 },
    ],
  },
]

mkdirSync(OUT_DIR, { recursive: true })

for (const fixture of fixtures) {
  const { samples, durationSec } = synthesize(fixture.melody, fixture)
  const filePath = join(OUT_DIR, fixture.name)
  writeWav(samples, fixture.sampleRate, filePath)
  console.log(
    `${fixture.name}  ${durationSec.toFixed(2)}s  ${fixture.sampleRate}Hz  ${fixture.melody.length} 个音`,
  )
}

console.log(`\n已写入 ${OUT_DIR}`)
