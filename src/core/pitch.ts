/** 音高换算。纯函数，进 core。 */

const A4_MIDI = 69
const A4_HZ = 440

/** MIDI 音符号转频率（Hz）。A4 = 69 = 440 Hz。 */
export function midiToHz(midi: number): number {
  return A4_HZ * 2 ** ((midi - A4_MIDI) / 12)
}

/** 频率转 MIDI 音符号（带小数，用于衡量音分偏差）。 */
export function hzToMidi(hz: number): number {
  return A4_MIDI + 12 * Math.log2(hz / A4_HZ)
}
