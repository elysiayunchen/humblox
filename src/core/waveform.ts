/**
 * 波形峰值压缩。
 *
 * 一段 30 秒的录音有 130 万个采样，画图只需要几百个点。这里把它压成
 * 「每个桶里的最大绝对值」——用峰值而不是平均，短促的音才不会被抹平。
 *
 * 纯函数，可以脱离浏览器测。
 */
export function computePeaks(samples: Float32Array, buckets: number): Float32Array {
  const out = new Float32Array(Math.max(buckets, 0))
  if (samples.length === 0 || buckets <= 0) return out

  const perBucket = samples.length / buckets
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    // 桶数比采样数还多时，每个桶至少覆盖一个采样，否则会凭空造出零值
    const start = Math.min(Math.floor(bucket * perBucket), samples.length - 1)
    const end = Math.max(
      Math.min(Math.floor((bucket + 1) * perBucket), samples.length),
      start + 1,
    )
    let peak = 0
    for (let i = start; i < end; i += 1) {
      const value = Math.abs(samples[i] ?? 0)
      if (value > peak) peak = value
    }
    out[bucket] = peak
  }
  return out
}

/** 一段录音的峰值包络，附带时长，够画图用了。 */
export interface WaveformData {
  peaks: Float32Array
  durationSec: number
}

/**
 * 从解码后的音频取出画图用的包络。
 * 多声道会先混成一路——画波形不需要立体声。
 */
export function extractWaveform(buffer: AudioBuffer, buckets = 600): WaveformData {
  const channelCount = buffer.numberOfChannels
  let samples: Float32Array

  if (channelCount === 1) {
    samples = buffer.getChannelData(0)
  } else {
    const mixed = new Float32Array(buffer.length)
    for (let channel = 0; channel < channelCount; channel += 1) {
      const data = buffer.getChannelData(channel)
      for (let i = 0; i < data.length; i += 1) {
        mixed[i] = (mixed[i] ?? 0) + (data[i] ?? 0) / channelCount
      }
    }
    samples = mixed
  }

  return { peaks: computePeaks(samples, buckets), durationSec: buffer.duration }
}
