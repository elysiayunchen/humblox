import { describe, expect, it } from 'vitest'
import {
  conditionForTranscription,
  dropUnsingableNotes,
  highPass,
  measureNoise,
  pruneNotesBelowNoise,
  removeDcOffset,
  spectralDenoise,
} from '@core/denoise'

const SR = 22050

/** 固定种子的白噪声：测试要可重复，不能用 Math.random。 */
function noise(length: number, amplitude: number, seed = 12345): Float32Array {
  const out = new Float32Array(length)
  let state = seed
  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0
    out[i] = ((state / 0xffffffff) * 2 - 1) * amplitude
  }
  return out
}

function sine(length: number, hz: number, amplitude: number, phase = 0): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.sin((2 * Math.PI * hz * i) / SR + phase) * amplitude
  }
  return out
}

/**
 * 带颤音的正弦，用累积相位做频率调制——人声的特征。
 * 机器音没有这个，降噪靠「音高动不动」区分它们。
 */
function vibrato(
  length: number,
  hz: number,
  amplitude: number,
  cents = 25,
  rate = 5.5,
): Float32Array {
  const out = new Float32Array(length)
  let phase = 0
  for (let i = 0; i < length; i += 1) {
    const t = i / SR
    const ratio = 2 ** ((cents / 1200) * Math.sin(2 * Math.PI * rate * t))
    phase += (2 * Math.PI * hz * ratio) / SR
    out[i] = Math.sin(phase) * amplitude
  }
  return out
}

function mix(...parts: Float32Array[]): Float32Array {
  const length = Math.max(...parts.map((part) => part.length))
  const out = new Float32Array(length)
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) out[i] = (out[i] ?? 0) + (part[i] ?? 0)
  }
  return out
}

function rms(samples: Float32Array, from = 0, to = samples.length): number {
  let sum = 0
  for (let i = from; i < to; i += 1) sum += (samples[i] ?? 0) ** 2
  return Math.sqrt(sum / Math.max(to - from, 1))
}

function db(value: number): number {
  return 20 * Math.log10(Math.max(value, 1e-12))
}

/** 用正交相关量某个频率的幅度，比看总 RMS 更能分清「哪一段被削了」。 */
function amplitudeAt(samples: Float32Array, hz: number): number {
  let re = 0
  let im = 0
  for (let i = 0; i < samples.length; i += 1) {
    const phase = (2 * Math.PI * hz * i) / SR
    re += (samples[i] ?? 0) * Math.cos(phase)
    im += (samples[i] ?? 0) * Math.sin(phase)
  }
  return (2 * Math.sqrt(re * re + im * im)) / samples.length
}

/** 前 0.4 秒的短音，用来模拟一个字的音头 */
function burst(totalSeconds = 2, hz = 440): Float32Array {
  const out = new Float32Array(Math.round(SR * totalSeconds))
  const tone = sine(Math.round(SR * 0.4), hz, 0.3)
  out.set(tone, Math.round(SR * 0.3))
  return out
}

describe('removeDcOffset', () => {
  it('把固定偏置换算掉，正弦本身不动', () => {
    const input = sine(2048, 220, 0.5)
    for (let i = 0; i < input.length; i += 1) input[i] = (input[i] ?? 0) + 0.25

    const out = removeDcOffset(input)
    const mean = out.reduce((sum, value) => sum + value, 0) / out.length
    expect(Math.abs(mean)).toBeLessThan(1e-5)
    // 去掉直流后与原正弦的差只剩偏移量，波形形状不变
    expect(Math.abs(rms(out) - 0.5 / Math.SQRT2)).toBeLessThan(0.02)
  })
})

describe('highPass', () => {
  it('砍掉 20 Hz 的低频轰鸣，保留 440 Hz 的哼唱', () => {
    const input = mix(sine(SR, 20, 0.5), sine(SR, 440, 0.5))
    const out = highPass(input, SR, 40)

    // 只取后半段，避开滤波器起始的暂态
    const inputTail = input.subarray(SR / 2)
    const outTail = out.subarray(SR / 2)
    expect(db(amplitudeAt(outTail, 20)) - db(amplitudeAt(inputTail, 20))).toBeLessThan(-12)
    expect(Math.abs(db(amplitudeAt(outTail, 440)) - db(amplitudeAt(inputTail, 440)))).toBeLessThan(
      1,
    )
  })

  it('不改变长度，空输入不炸', () => {
    expect(highPass(new Float32Array(0), SR).length).toBe(0)
    expect(highPass(sine(1000, 440, 0.2), SR).length).toBe(1000)
  })
})

describe('measureNoise', () => {
  it('底噪取安静段，人声取响的那一段', () => {
    const clean = burst(2)
    const input = mix(clean, noise(clean.length, 0.001))
    const profile = measureNoise(input, SR)

    expect(db(0.001 / Math.sqrt(3))).toBeCloseTo(profile.floorDb, 0)
    // 人声峰值 0.3，底噪约 −64 dB，信噪比应在 30 dB 以上
    expect(profile.snrDb).toBeGreaterThan(28)
    expect(profile.snrDb).toBeLessThan(60)
  })

  it('整段都在响时信噪比不会虚高', () => {
    const profile = measureNoise(sine(SR, 220, 0.3), SR)
    expect(profile.snrDb).toBeLessThan(6)
  })
})

describe('spectralDenoise', () => {
  it('纯噪声被压下去，且不产生 NaN', () => {
    const input = noise(SR * 2, 0.02)
    const out = spectralDenoise(input, SR)

    expect(out.length).toBe(input.length)
    expect(out.some((value) => !Number.isFinite(value))).toBe(false)
    // 稳态部分至少压掉 6 dB
    const from = Math.round(SR * 0.5)
    expect(db(rms(out, from)) - db(rms(input, from))).toBeLessThan(-6)
  })

  it('把音头留在原处：有音符的那 0.4 秒只掉一点点', () => {
    const clean = burst(2, 440)
    const input = mix(clean, noise(clean.length, 0.01))
    const out = spectralDenoise(input, SR)

    const from = Math.round(SR * 0.45)
    const to = Math.round(SR * 0.65)
    const kept = db(amplitudeAt(out.subarray(from, to), 440)) - db(amplitudeAt(input.subarray(from, to), 440))
    expect(kept).toBeGreaterThan(-3)
  })

  it('一直响着的、带颤音的持续音不被当成噪声抹掉', () => {
    // 人声是「基频 + 一串泛音 + 颤音」；这里用带颤音的 200 Hz 加两次谐波模拟
    const voice = mix(
      vibrato(SR * 2, 200, 0.3),
      vibrato(SR * 2, 400, 0.12),
      vibrato(SR * 2, 600, 0.06),
    )
    const input = mix(voice, noise(SR * 2, 0.01))
    const out = spectralDenoise(input, SR)

    const from = SR
    const kept =
      db(amplitudeAt(out.subarray(from), 200)) - db(amplitudeAt(input.subarray(from), 200))
    // 最多落到衰减下限（−12 dB），不会被当成噪声清空
    expect(kept).toBeGreaterThan(-13)
  })

  it('一直响、没有泛音的定频声按机器音压掉', () => {
    // 电源啸叫、电机、风扇定频声的特征：单根谱线、整段都在、没有泛音
    const input = mix(sine(SR * 2, 220, 0.1), noise(SR * 2, 0.01))
    const out = spectralDenoise(input, SR)

    const from = SR
    const removed =
      db(amplitudeAt(out.subarray(from), 220)) - db(amplitudeAt(input.subarray(from), 220))
    expect(removed).toBeLessThan(-20)
  })

  it('太短于一个分析窗的输入原样返回', () => {
    const input = noise(200, 0.1)
    expect(spectralDenoise(input, SR)).toEqual(input)
  })

  it('不衰减时输出等于输入：重叠相加的归一化是对的', () => {
    const input = mix(vibrato(SR, 330, 0.3), noise(SR, 0.02, 7))
    const out = spectralDenoise(input, SR, { overSubtraction: 0, floorGain: 1 })

    let worst = 0
    for (let i = 0; i < input.length; i += 1) {
      worst = Math.max(worst, Math.abs((out[i] ?? 0) - (input[i] ?? 0)))
    }
    expect(worst).toBeLessThan(1e-4)
  })
})

describe('conditionForTranscription', () => {
  it('干净录音只过去直流与高通，不做频谱处理', () => {
    const input = mix(burst(2, 440), noise(2 * SR, 0.0005))
    const { samples, noise: profile } = conditionForTranscription(input, SR)

    expect(profile.denoised).toBe(false)
    expect(profile.snrDb).toBeGreaterThan(25)
    // 波形基本保持原样（高通只动了 40 Hz 以下）
    const from = Math.round(SR * 0.45)
    expect(Math.abs(db(rms(samples, from)) - db(rms(input, from)))).toBeLessThan(2)
  })

  it('吵的录音会动手，并且不动入参', () => {
    const input = mix(burst(2, 440), noise(2 * SR, 0.05))
    const copy = input.slice()
    const { samples, noise: profile } = conditionForTranscription(input, SR)

    expect(profile.denoised).toBe(true)
    expect(profile.snrDb).toBeLessThan(25)
    expect(input).toEqual(copy)
    expect(samples.length).toBe(input.length)
  })
})

describe('pruneNotesBelowNoise', () => {
  // 2 秒底噪里，只在 0.5 到 1.1 秒唱了一个 A4：那个音在，别的音高都不在
  const audio = noise(2 * SR, 0.002)
  const voice = vibrato(Math.round(SR * 0.6), 440, 0.3)
  for (let i = 0; i < voice.length; i += 1) {
    audio[Math.round(SR * 0.5) + i] = (audio[Math.round(SR * 0.5) + i] ?? 0) + (voice[i] ?? 0)
  }
  const floor = measureNoise(audio, SR).floorDb
  const note = (midi: number, amplitude = 0.8) => ({
    startSeconds: 0.6,
    durSeconds: 0.5,
    midi,
    amplitude,
  })

  it('底噪的估计落在安静段上（前提：这段录音只有一句唱）', () => {
    expect(floor).toBeLessThan(-50)
  })

  it('频点上真有声音的音留下', () => {
    const kept = pruneNotesBelowNoise([note(69)], audio, SR, floor)
    expect(kept).toHaveLength(1)
  })

  it('频点上什么也没有的鬼音删掉', () => {
    // 220 Hz（A3）在这段音频里根本没有声音，模型却可能编出来
    const kept = pruneNotesBelowNoise([note(57)], audio, SR, floor)
    expect(kept).toHaveLength(0)
  })

  it('力度门槛：吵的时候弱音不认', () => {
    const kept = pruneNotesBelowNoise([note(69, 0.3)], audio, SR, floor, { minAmplitude: 0.5 })
    expect(kept).toHaveLength(0)
  })

  it('超过奈奎斯特频率的音不去量，原样放行', () => {
    const kept = pruneNotesBelowNoise([note(130)], audio, SR, floor)
    expect(kept).toHaveLength(1)
  })

  it('低音区单独一档下限：0.4 的力度在低音区留下，中音区照旧删', () => {
    // 同一个音高（A4，频点上确实有声音），只改「算不算低音区」这一个条件
    const keptAsLow = pruneNotesBelowNoise([note(69, 0.4)], audio, SR, floor, {
      minAmplitude: 0.5,
      lowMinAmplitude: 0.35,
      lowMidiMax: 69,
    })
    expect(keptAsLow).toHaveLength(1)

    const keptAsMid = pruneNotesBelowNoise([note(69, 0.4)], audio, SR, floor, {
      minAmplitude: 0.5,
      lowMinAmplitude: 0.35,
      lowMidiMax: 52,
    })
    expect(keptAsMid).toHaveLength(0)
  })

  it('低音区放宽后仍然要过频谱复核：频点上没声音的低音不留', () => {
    const kept = pruneNotesBelowNoise([note(45, 0.4)], audio, SR, floor, {
      minAmplitude: 0.5,
      lowMinAmplitude: 0.35,
    })
    expect(kept).toHaveLength(0)
  })
})

describe('dropUnsingableNotes', () => {
  const note = (midi: number, amplitude = 0.4) => ({
    startSeconds: 0.01,
    durSeconds: 0.12,
    midi,
    amplitude,
  })

  it('空录起手爆音被当成 A#0 的那种音删掉', () => {
    // 2026-12-01/02 的 117 条空录，每条都只回这一个音
    expect(dropUnsingableNotes([note(22)])).toHaveLength(0)
  })

  it('人声最低音 E1 及以上都留着', () => {
    expect(dropUnsingableNotes([note(28), note(40), note(60)])).toHaveLength(3)
  })
})
