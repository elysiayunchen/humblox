/**
 * 数据模型的公共类型。
 *
 * 单位约定（PLAN 6.4）：进入工程之后，音符一律以「拍」记录，不记录秒。
 * 这样片段的速度与歌曲的速度天然分离——改歌曲速度时，片段自动跟随，
 * 不需要对音频做变速。转谱引擎的原始输出是秒，属于临时中间态。
 */

/** 工程内的音符，时间单位是拍。 */
export interface Note {
  /** 起点，单位是拍 */
  beat: number
  /** 时值，单位是拍 */
  dur: number
  /** 音高，MIDI 音符号 */
  midi: number
  /** 力度，0 到 1 */
  vel: number
}

/** 转谱引擎输出的音符，时间单位是秒，尚未对齐到任何网格。 */
export interface RawNote {
  startSeconds: number
  durSeconds: number
  /** MIDI 音符号（基本音高，小数部分表示音分偏差） */
  midi: number
  /** 幅度，0 到 1，对应原声的响度 */
  amplitude: number
}
