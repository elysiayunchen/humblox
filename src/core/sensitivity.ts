/**
 * 灵敏度 → 模型参数。
 *
 * 界面上只有一根滑杆，但底下动两个东西：起音阈值（多容易被判定为「这里有个音」）
 * 和最短音符长度（多短的音才值得保留）。放在 core 是因为这是纯映射，
 * 不碰浏览器也不碰模型，可以单独测。
 */

export interface TranscribeParams {
  /** 0 到 1，0 = 只留明确的音，1 = 细节都收进来 */
  sensitivity: number
  onsetThreshold: number
  minNoteLengthFrames: number
}

/** 模型的一帧时长：22050 / 256 ≈ 86.13 fps，所以一帧约 11.6ms */
export const FRAME_MS = 1000 / (22050 / 256)

/**
 * 0.5 对应 M0 实测出的最优点（onset 0.5 / 最短 7 帧，Vocadito 40 段上 F1 59%）。
 * 两端各留余量：最严 onset 0.62 / 11 帧（约 128ms），最松 onset 0.38 / 3 帧（约 35ms）。
 */
export function sensitivityToParams(sensitivity: number): TranscribeParams {
  // NaN 或 Infinity 一律当作默认值，别把离谱参数喂给模型
  const safe = Number.isFinite(sensitivity) ? sensitivity : 0.5
  const clamped = Math.min(Math.max(safe, 0), 1)
  return {
    sensitivity: clamped,
    onsetThreshold: Number((0.62 - 0.24 * clamped).toFixed(3)),
    minNoteLengthFrames: Math.round(11 - 8 * clamped),
  }
}
