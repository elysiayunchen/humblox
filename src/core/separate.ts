/**
 * 深度清洗（源分离）的纯逻辑：切块、加窗、重叠相加。
 *
 * 为什么要把这部分单独拎出来：真正跑推理的 onnxruntime-web 只能在 Worker 里
 * 跑、也只在 WebGPU 上跑得动（WASM 单线程实测 14 倍实时，多线程直接 OOM），
 * 那一层没法在单元测试里验证。能验证的是「块怎么切、怎么拼回去」——
 * 拼错的表现是整段人声出现周期性的音量起伏，听起来像颤音，很难查。
 *
 * 模型是 htdemucs（Demucs v4 的混合时域/频域版本）导出的 ONNX：
 * 输入 mix 形状 [1, 2, 343980]，也就是固定 7.8 秒、44.1k、双声道；
 * 输出 stems 形状 [1, 4, 2, 343980]，行序 drums / bass / other / vocals，
 * 我们要的是第 3 行。
 */

/** 模型要求的采样率。低于这个值的输入由浏览器重采样，不在这里做。 */
export const SEPARATION_SAMPLE_RATE = 44100

/** 模型要求的单块长度：7.8 秒。多一个采样都不行，ONNX 图里写死了。 */
export const SEPARATION_SEGMENT = 343980

/**
 * 相邻块的重叠比例。
 *
 * 取 0.25（Demucs 官方 apply_model 的默认值）。重叠越大拼接越平滑，
 * 但推理次数线性增加——0.5 会让 10 秒的哼唱从 2 次变成 4 次。
 */
export const SEPARATION_OVERLAP = 0.25

/** vocals 在输出 stems 里的行号。 */
export const VOCALS_STEM_INDEX = 3

/**
 * 模型从哪里来、有多大、缓存叫什么。
 *
 * 158MB 塞不进 GitHub Pages（单文件上限 100MB，仓库也吃不消），
 * 所以第一次点「深度清洗」时从 HuggingFace 直接下载，之后进 CacheStorage。
 * 权重是 Demucs 的 MIT 权重，与本项目的 MIT 兼容；UVR 系 MDX 权重许可不明，
 * 而且实测在「哼唱 + 嗡声」上会把人声判反（详见 docs/DECISIONS.md D-015）。
 */
export const SEPARATION_MODEL = {
  url: 'https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/main/htdemucs_fp16weights.onnx',
  bytes: 165_612_636,
  cacheName: 'humblox-separation',
  /*
   * 缓存键必须是绝对 URL。CacheStorage 会把字符串键按「当前文档/Worker 的
   * base URL」解析成绝对地址——页面把它解析成站点根，Worker 把它解析成
   * worker 脚本所在目录，于是同一个文件在两边是两个键，缓存永远读不到。
   * 用一个假的固定域名，两边解析结果一致（这个地址从来不会被真的请求）。
   */
  cacheKey: 'https://humblox.invalid/separation/htdemucs-fp16weights-v1.onnx',
} as const

/** 一块要送给模型的区间。 */
export interface ChunkPlan {
  /** 在原信号里的起点（采样点） */
  start: number
  /** 这一块在模型里占满 SEPARATION_SEGMENT，超出原信号的部分补零 */
  validLength: number
}

/**
 * 把整段信号切成模型吃得下的块。
 *
 * 末尾那块不特殊处理：起点仍然按固定步长推进，超出原信号的部分补零。
 * 试过「最后一块往前挪，让它刚好贴住结尾」，结果是同一段音频被推理两次
 * 而窗口不同，拼接处出现一个窄带凹陷——不如老老实实补零。
 */
export function planChunks(
  totalLength: number,
  segment: number = SEPARATION_SEGMENT,
  overlap: number = SEPARATION_OVERLAP,
): ChunkPlan[] {
  if (!Number.isFinite(totalLength) || totalLength <= 0) return []
  if (segment <= 0) throw new Error('segment 必须是正数')
  if (overlap < 0 || overlap >= 1) throw new Error('overlap 必须落在 [0, 1)')

  const hop = Math.max(1, Math.round(segment * (1 - overlap)))
  const plan: ChunkPlan[] = []
  for (let start = 0; start < totalLength; start += hop) {
    plan.push({ start, validLength: Math.min(segment, totalLength - start) })
  }
  return plan
}

/**
 * 拼接用的窗：半个升余弦，归一化在 overlapAdd 里做。
 *
 * 用升余弦而不是矩形窗，是因为重叠区两块的推理结果并不相等
 * （模型对边缘的处理不一样），矩形窗相加会在接缝处留下台阶感。
 */
export function chunkWindow(length: number): Float32Array<ArrayBuffer> {
  const window = new Float32Array(length)
  if (length <= 1) {
    window.fill(1)
    return window
  }
  for (let index = 0; index < length; index += 1) {
    window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (index + 0.5)) / length)
  }
  return window
}

/**
 * 重叠相加：把每块的推理结果按窗加权叠回整段，再除以权重和。
 *
 * 除以权重和这一步不能省。0.25 的重叠下窗函数不满足 COLA（常数重叠相加），
 * 不归一化就会在每 7.8 秒的位置留下可听的音量鼓包。
 */
export function overlapAdd(
  parts: readonly Float32Array[],
  plan: readonly ChunkPlan[],
  totalLength: number,
  segment: number = SEPARATION_SEGMENT,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(totalLength)
  const weight = new Float32Array(totalLength)
  const window = chunkWindow(segment)

  for (let index = 0; index < parts.length; index += 1) {
    const chunk = parts[index]
    const item = plan[index]
    if (chunk === undefined || item === undefined) continue
    const count = Math.min(segment, chunk.length)
    for (let offset = 0; offset < count; offset += 1) {
      const target = item.start + offset
      if (target >= totalLength) break
      const gain = window[offset] ?? 1
      out[target] = (out[target] ?? 0) + (chunk[offset] ?? 0) * gain
      weight[target] = (weight[target] ?? 0) + gain
    }
  }

  for (let index = 0; index < totalLength; index += 1) {
    const sum = weight[index] ?? 0
    if (sum > 1e-6) out[index] = (out[index] ?? 0) / sum
  }
  return out
}

/**
 * 判断这台机器能不能跑深度清洗。
 *
 * 只认 WebGPU。WASM 兜底实测不可用（单线程 14 倍实时，多线程 bad_alloc），
 * 与其让用户等两分钟再失败，不如一开始就说清楚。
 */
export function isSeparationSupported(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator
}

