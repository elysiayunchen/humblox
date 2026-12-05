/**
 * 深度清洗的 Worker：下载模型、跑 htdemucs、把 vocals 轨拼回整段。
 *
 * 为什么非要放 Worker：模型 158MB，建 session 时内存峰值是权重的两倍多，
 * 在主线程上做会把页面卡死十几秒；而且 ORT 的 WASM 后端本来就是同步阻塞。
 *
 * 实测（2026-12-05，Chrome / 16 核）：
 *   - WebGPU：建 session 24s，7.8 秒的块 0.66 秒，首块含着色器编译 4.5 秒。
 *   - WASM 单线程：建 session 40s，7.8 秒的块 45 秒。不可用。
 *   - WASM 多线程：建 session 就 bad_alloc。
 * 所以这里只申请 webgpu，拿不到就让上层报「浏览器不支持」。
 */
import type * as OrtTypes from 'onnxruntime-web'
import {
  SEPARATION_MODEL,
  SEPARATION_SAMPLE_RATE,
  SEPARATION_SEGMENT,
  VOCALS_STEM_INDEX,
  overlapAdd,
  planChunks,
} from '@core/separate'

/**
 * ONNX Runtime 的浏览器版从这里取。
 *
 * 不把它打进产物：它的 WebGPU 运行时是一个 28MB 的 wasm，进了 dist 就等于
 * 每次部署都驮着 28MB，而用不到深度清洗的用户一个字节都不该下载。
 * 代价是运行时依赖这个 CDN——可以接受，因为这条功能本来就要联网下 158MB 模型。
 * 版本必须与 package.json 里的 onnxruntime-web 对齐，类型也是从那里来的。
 */
const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort.min.mjs'

let ortPromise: Promise<typeof OrtTypes> | null = null
function loadOrt(): Promise<typeof OrtTypes> {
  if (ortPromise === null) {
    ortPromise = import(/* @vite-ignore */ ORT_CDN) as Promise<typeof OrtTypes>
  }
  return ortPromise
}

export interface RunMessage {
  type: 'run'
  /** 左声道，44.1k */
  left: Float32Array<ArrayBuffer>
  /** 右声道，44.1k */
  right: Float32Array<ArrayBuffer>
}

export type WorkerOutMessage =
  | { type: 'download'; loaded: number; total: number }
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }
  | { type: 'error'; message: string }

/*
 * Worker 里的 self 在 TS 的 DOM 类型里被当成 Window，postMessage 的第二个参数
 * 对不上（Window 要 targetOrigin）。这里只借它的通道能力，一小段类型断言比
 * 引一整套 webworker lib 干净。
 */
const post = (message: WorkerOutMessage, transfer: Transferable[] = []): void => {
  ;(self as unknown as { postMessage: (m: unknown, t?: Transferable[]) => void }).postMessage(
    message,
    transfer,
  )
}

/**
 * 取模型字节：先看 CacheStorage，没有再流式下载并边下边报进度。
 *
 * 之所以自己下载而不让 ORT 直接吃 URL：一次 158MB 的下载如果没有任何反馈，
 * 用户会以为点坏了；而且我们要把它塞进 CacheStorage，第二次点击立刻可用。
 */
async function loadModelBytes(): Promise<Uint8Array> {
  let cache: Cache | null = null
  try {
    cache = await caches.open(SEPARATION_MODEL.cacheName)
    const hit = await cache.match(SEPARATION_MODEL.cacheKey)
    if (hit !== undefined) {
      post({ type: 'download', loaded: SEPARATION_MODEL.bytes, total: SEPARATION_MODEL.bytes })
      return new Uint8Array(await hit.arrayBuffer())
    }
  } catch {
    // 隐私模式下没有 CacheStorage，退化成每次现下
    cache = null
  }

  const response = await fetch(SEPARATION_MODEL.url)
  if (!response.ok) {
    throw new Error(`模型下载失败：HTTP ${response.status}`)
  }
  const total = Number(response.headers.get('content-length') ?? SEPARATION_MODEL.bytes)
  const reader = response.body?.getReader()
  if (reader === undefined) {
    const buffer = await response.arrayBuffer()
    return new Uint8Array(buffer)
  }

  const bytes = new Uint8Array(total)
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes.set(value, loaded)
    loaded += value.byteLength
    post({ type: 'download', loaded, total })
  }

  if (cache !== null) {
    try {
      await cache.put(SEPARATION_MODEL.cacheKey, new Response(bytes.slice()).clone())
    } catch {
      // 缓存失败不影响这次使用
    }
  }
  return bytes.subarray(0, loaded)
}

async function createSession(bytes: Uint8Array): Promise<OrtTypes.InferenceSession> {
  const ort = await loadOrt()
  // wasm 之类的附加资源也跟着同一个 CDN 走，别指向站点根
  ort.env.wasm.wasmPaths = ORT_CDN.replace(/[^/]+$/, '')
  /*
   * 这三个开关是踩出来的，不是抄的：把模型交给 WebGPU 时，默认的内存池 +
   * 图优化会让权重在显存之外再复制一份，直接 bad_alloc；关掉之后同一个模型
   * 能正常建 session（代价是没有算子融合，慢一点，但能从「用不了」变成「能用」）。
   */
  return ort.InferenceSession.create(bytes, {
    /*
     * 只写 webgpu 不行：htdemucs 的 istft 段里有 ConstantOfShape 这类 WebGPU
     * 算子集里没有的节点，没有兜底 provider 就会在会话构建阶段直接报
     * 「Provider type ... is not set」。加上 wasm 让这几颗算子落回 CPU，
     * 它们只占整条链路的零头（实测 istft 只占 0.6%）。
     */
    executionProviders: ['webgpu', 'wasm'],
    graphOptimizationLevel: 'disabled',
    enableCpuMemArena: false,
    enableMemPattern: false,
  })
}

async function run(message: RunMessage): Promise<void> {
  const { left, right } = message
  if (left.length !== right.length) throw new Error('左右声道长度不一致')

  const ore = await loadOrt()
  const bytes = await loadModelBytes()
  const session = await createSession(bytes)

  const plan = planChunks(left.length)
  const input = new Float32Array(2 * SEPARATION_SEGMENT)
  const vocalsLeftParts: Float32Array[] = []
  const vocalsRightParts: Float32Array[] = []

  for (let index = 0; index < plan.length; index += 1) {
    const item = plan[index]
    if (item === undefined) continue
    const { start, validLength } = item
    input.fill(0)
    input.set(left.subarray(start, start + validLength), 0)
    input.set(right.subarray(start, start + validLength), SEPARATION_SEGMENT)

    const tensor = new ore.Tensor('float32', input, [1, 2, SEPARATION_SEGMENT])
    const output = await session.run({ mix: tensor })
    const stems = output.stems?.data
    if (stems === undefined) throw new Error('模型输出里没有 stems')
    if (!(stems instanceof Float32Array)) throw new Error('模型输出不是 float32')

    /*
     * [1, 4, 2, SEG]：先跳过前面三个 stem，再按声道切开。
     * 这里复制而不是 slice 引用：ORT 的输出张量下一轮会被复用，
     * 留着视图会在拼接时读到已经被覆盖的数据。
     */
    const base = VOCALS_STEM_INDEX * 2 * SEPARATION_SEGMENT
    vocalsLeftParts.push(
      new Float32Array(stems.subarray(base, base + SEPARATION_SEGMENT)),
    )
    vocalsRightParts.push(
      new Float32Array(stems.subarray(base + SEPARATION_SEGMENT, base + 2 * SEPARATION_SEGMENT)),
    )

    post({ type: 'progress', done: index + 1, total: plan.length })
  }

  const vocalsLeft = overlapAdd(vocalsLeftParts, plan, left.length)
  const vocalsRight = overlapAdd(vocalsRightParts, plan, right.length)
  post({ type: 'done', left: vocalsLeft, right: vocalsRight }, [
    vocalsLeft.buffer,
    vocalsRight.buffer,
  ])
}

self.onmessage = (event: MessageEvent<RunMessage>) => {
  if (event.data?.type !== 'run') return
  void run(event.data).catch((error: unknown) => {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  })
}

void SEPARATION_SAMPLE_RATE

