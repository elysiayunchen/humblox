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
 * 默认灵敏度。
 *
 * 界面的初始值、传参缺省时的兜底值、使用说明里写的数字，全都引用这一个常量。
 * 2026-12-01 出过一次「界面 0.50、注释 0.6、说明书 0.60」三处打架的事故，
 * 原因就是页面里各写了一个字面量——所以以后不许再手写这个数。
 *
 * 取 0.6，而不是 F1 最高的那个点。
 *
 * 0.5 在 Vocadito 上 F1 最高（59.0% / 召回 59.3%），但那是「唱歌」数据。
 * 实际用起来，用户最先抱怨的是**漏音**而不是多出假音——漏掉的音是听不出来的损失，
 * 多出来的假音拖一下滑杆就能去掉。
 *
 * 0.6 对应 onset 0.476 / 最短 6 帧（约 70ms），召回约高 2-3 个点，精确度只掉一点。
 * 两端仍留余量：最严 onset 0.62 / 11 帧（约 128ms），最松 onset 0.38 / 3 帧（约 35ms）。
 */
export const DEFAULT_SENSITIVITY = 0.6

export function sensitivityToParams(sensitivity: number): TranscribeParams {
  // NaN 或 Infinity 一律当作默认值，别把离谱参数喂给模型
  const safe = Number.isFinite(sensitivity) ? sensitivity : DEFAULT_SENSITIVITY
  const clamped = Math.min(Math.max(safe, 0), 1)
  return {
    sensitivity: clamped,
    onsetThreshold: Number((0.62 - 0.24 * clamped).toFixed(3)),
    minNoteLengthFrames: Math.round(11 - 8 * clamped),
  }
}
