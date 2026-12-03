/**
 * 生成「吵闹环境下的哼唱」夹具。
 *
 * 真机录进来的噪声没法进版本库，又不该在测试里现算（每次跑都得一样），
 * 所以直接拿干净的《小星星》夹具加料，输出一个固定的 WAV：
 *   1. 宽带嘶声，模拟风扇与电脑底噪；
 *   2. 55 Hz 低频轰鸣，模拟空调与桌面的低频传导；
 *   3. 一直响的 220 Hz 纯音，模拟电源/电机那种「有音高、但不是人声」的固定音。
 *
 * 220 Hz 是 A3，而《小星星》这句只有 C4 / G4 / A4，所以它会变成一堆
 * 「看起来像音符」的假音——降噪要证明的就是这些不出现。
 *
 * 用法：node scripts/make-noise-fixture.mjs
 * 输出：tests/fixtures/synth/twinkle-noisy-22050.wav
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '../tests/fixtures/synth/twinkle-22050.wav')
const OUT = join(HERE, '../tests/fixtures/synth/twinkle-noisy-22050.wav')

/** 读 16-bit 单声道 WAV，只取 data 段。 */
function readWav(filePath) {
  const buffer = readFileSync(filePath)
  const sampleRate = buffer.readUInt32LE(24)
  const dataBytes = buffer.readUInt32LE(40)
  const samples = new Float32Array(dataBytes / 2)
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = buffer.readInt16LE(44 + i * 2) / 32768
  }
  return { samples, sampleRate }
}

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

/** 固定种子的伪随机：测试夹具必须每次生成都一样。 */
function makeRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0xffffffff
  }
}

const { samples: clean, sampleRate } = readWav(SRC)
const out = new Float32Array(clean.length + Math.round(sampleRate * 0.4))
out.set(clean)

const random = makeRandom(20261203)
const hissGain = 0.05
const rumbleGain = 0.06
const toneGain = 0.09

let rmsClean = 0
for (const value of clean) rmsClean += value * value
rmsClean = Math.sqrt(rmsClean / clean.length)
const db = (value) => 20 * Math.log10(Math.max(value, 1e-9))

for (let i = 0; i < out.length; i += 1) {
  const t = i / sampleRate
  const hiss = (random() * 2 - 1) * hissGain
  const rumble = Math.sin(2 * Math.PI * 55 * t) * rumbleGain
  const tone = Math.sin(2 * Math.PI * 220 * t) * toneGain
  out[i] = Math.max(-1, Math.min(1, (out[i] ?? 0) + hiss + rumble + tone))
}

let rmsNoisy = 0
for (const value of out) rmsNoisy += value * value
rmsNoisy = Math.sqrt(rmsNoisy / out.length)

writeWav(out, sampleRate, OUT)
console.log(`干净 RMS ${db(rmsClean).toFixed(1)} dBFS，加噪后 ${db(rmsNoisy).toFixed(1)} dBFS`)
console.log(`样子上的信噪比约 ${db(rmsClean / Math.sqrt(rmsNoisy ** 2 - rmsClean ** 2)).toFixed(1)} dB`)
console.log(`已写入 ${OUT}（${(out.length / sampleRate).toFixed(2)}s @ ${sampleRate}Hz）`)
