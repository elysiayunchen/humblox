/**
 * 深度清洗的调用入口（主线程这一侧）。
 *
 * 这里只做三件事：起 Worker、把进度翻成人能看的说法、把结果重采样回转谱
 * 管道要的格式。真正的推理在 separate.worker.ts 里。
 */
import { SEPARATION_SAMPLE_RATE } from '@core/separate'
import type { RunMessage, WorkerOutMessage } from '../workers/separate.worker'

export type SeparationPhase = 'download' | 'run'

export interface SeparationProgress {
  phase: SeparationPhase
  /** 0 到 1 */
  ratio: number
  /** 下载时是字节，推理时是块 */
  detail: string
}

export interface SeparationHandle {
  promise: Promise<AudioBuffer>
  cancel: () => void
}

/** 把一段 AudioBuffer 拆成左右声道；单声道就复制一份，模型只吃双声道。 */
export function splitStereo(buffer: AudioBuffer): { left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> } {
  const left = new Float32Array(buffer.getChannelData(0))
  const right =
    buffer.numberOfChannels > 1
      ? new Float32Array(buffer.getChannelData(1))
      : new Float32Array(left)
  return { left, right }
}

/**
 * 把分离出来的双声道重采样成 22050 单声道。
 *
 * 借浏览器的重采样器（OfflineAudioContext）而不是自己写线性插值：
 * 线性插值在 11kHz 以上不会滤掉，噪声会折回可听段，正好落在哼唱的音域里。
 */
export async function resampleToModelInput(
  left: Float32Array<ArrayBuffer>,
  right: Float32Array<ArrayBuffer>,
  sourceRate: number,
  targetRate: number,
): Promise<AudioBuffer> {
  const frames = left.length
  const channels = 2
  const source = new AudioBuffer({ length: frames, numberOfChannels: channels, sampleRate: sourceRate })
  source.copyToChannel(left, 0)
  source.copyToChannel(right, 1)

  const monoFrames = Math.max(1, Math.round((frames * targetRate) / sourceRate))
  const offline = new OfflineAudioContext(1, monoFrames, targetRate)
  const node = offline.createBufferSource()
  node.buffer = source
  // 双声道下混成单声道就靠这个默认的 channelCountMode，不用额外接节点
  node.connect(offline.destination)
  node.start()
  return offline.startRendering()
}

/**
 * 跑一次分离。返回的 promise 在取消时 reject，调用方据此回到空闲态。
 */
export function separateVocals(
  left: Float32Array<ArrayBuffer>,
  right: Float32Array<ArrayBuffer>,
  onProgress?: (progress: SeparationProgress) => void,
): SeparationHandle {
  const worker = new Worker(new URL('../workers/separate.worker.ts', import.meta.url), {
    type: 'module',
  })

  let cancelled = false
  let abort: ((error: Error) => void) | null = null

  const promise = new Promise<AudioBuffer>((resolve, reject) => {
    abort = reject
    worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      const message = event.data
      if (message.type === 'download') {
        const ratio = message.total > 0 ? message.loaded / message.total : 0
        onProgress?.({
          phase: 'download',
          ratio,
          detail: `${(message.loaded / 1048576).toFixed(0)} / ${(message.total / 1048576).toFixed(0)} MB`,
        })
        return
      }
      if (message.type === 'progress') {
        onProgress?.({
          phase: 'run',
          ratio: message.total > 0 ? message.done / message.total : 0,
          detail: `${message.done} / ${message.total}`,
        })
        return
      }
      if (message.type === 'error') {
        reject(new Error(message.message))
        worker.terminate()
        return
      }

      const frames = message.left.length
      const buffer = new AudioBuffer({
        length: frames,
        numberOfChannels: 2,
        sampleRate: SEPARATION_SAMPLE_RATE,
      })
      buffer.copyToChannel(message.left, 0)
      buffer.copyToChannel(message.right, 1)
      resolve(buffer)
      worker.terminate()
    }

    worker.onerror = (event: ErrorEvent) => {
      reject(new Error(event.message || '深度清洗的 Worker 崩了'))
      worker.terminate()
    }

    const run: RunMessage = { type: 'run', left, right }
    worker.postMessage(run, [left.buffer, right.buffer])
  })

  return {
    promise,
    cancel: () => {
      if (cancelled) return
      cancelled = true
      worker.terminate()
      // Worker 被打断后不会再回消息，必须自己把 promise 结掉，否则界面永远停在进度条上
      abort?.(new Error('已取消'))
    },
  }
}


