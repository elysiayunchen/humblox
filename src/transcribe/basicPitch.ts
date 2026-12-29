/**
 * Basic Pitch 转谱封装。
 *
 * 这一层只做三件事：把任意采样率的音频喂成模型要的格式、跑推理、把结果
 * 换成项目自己的 RawNote。乐理层面的处理（调性、量化、贴调）不在这里。
 *
 * 模型的硬性要求：22050 Hz、单声道。传别的采样率会直接抛错，所以必须先重采样。
 */
import {
  BasicPitch,
  addPitchBendsToNoteEvents,
  noteFramesToTime,
  outputToNotesPoly,
  type NoteEventTime,
} from '@spotify/basic-pitch'
import { getBackend } from '@tensorflow/tfjs'
import type { RawNote } from '@core/types'
import { removeHarmonicArtifacts } from '@core/pitchArtifacts'
import { fillPitchGaps } from '@core/pitchGapFill'
import {
  conditionForTranscription,
  dropUnsingableNotes,
  measureNoise,
  pruneNotesBelowNoise,
  type NoiseProfile,
} from '@core/denoise'
import { fuseNoteStreams, mergeAdjacentSamePitch, pruneWeakNotes } from '@core/merge'
import { DEFAULT_SENSITIVITY, sensitivityToParams, type TranscribeParams } from '@core/sensitivity'
import { notesFromPitchFrames } from '@core/pitchSegments'
import { detectStablePitchNotes } from './pitchSupplement'

/** Basic Pitch 只接受这个采样率。 */
export const MODEL_SAMPLE_RATE = 22050

/** 模型文件相对站点根的位置，构建后从 public 原样拷过去。 */
const MODEL_PATH = 'models/basic-pitch/model.json'

export interface EngineStats {
  /** 模型图加载耗时，毫秒 */
  modelLoadMs: number
  /** tfjs 实际使用的后端。webgl 表示有 GPU 加速，cpu 表示在裸算 */
  backend: string
}

export interface TranscribeOptions {
  /**
   * 灵敏度，0 到 1。界面会传当前滑杆值；不传时用 DEFAULT_SENSITIVITY。
   * 0 = 只留明确的音（少而准），1 = 细节都收进来（多而全）。
   * 界面上是一根滑杆，对应到模型的检出阈值与最短音符长度。
   */
  sensitivity?: number
  /** 怎么从模型输出里取音符：onset 靠起音检测，pitch 只看逐帧音高 */
  mode?: 'onset' | 'pitch' | 'fuse'
  /** 用原声上的稳定单音基频补识别结果未覆盖的长空档。 */
  fillStablePitchGaps?: boolean
  /**
   * 强制做「逐音复核」，即使底噪测出来很干净。
   *
   * 给深度清洗用：分离之后那段音频看起来干净（SNR 能到 40dB 以上），按默认
   * 规则会直接旁路复核，可是分离残留的机器音（比如没被吃掉的 220Hz）照样能
   * 骗出假音。清洗过的东西一律复核一遍，不然会在"更干净"之后反而多出几个音。
   */
  forceVerify?: boolean
}

export type { TranscribeParams }

export interface TranscribeResult {
  notes: RawNote[]
  /** 整理之前的音符数。它和 notes.length 的比值就是「碎片率」，M0 的观察指标之一。 */
  rawCount: number
  /** 纯推理耗时，毫秒，不含重采样与模型加载 */
  inferenceMs: number
  /** 送入模型的音频时长，毫秒 */
  audioMs: number
  engine: EngineStats
  params: TranscribeParams
  /** 这次用的是哪种取音方式 */
  mode: 'onset' | 'pitch' | 'fuse'
  /** 送进模型之前测到的底噪画像。界面据此判断要不要提醒「环境太吵」 */
  noise: NoiseProfile
}

let enginePromise: Promise<BasicPitch> | null = null
let engineStats: EngineStats = { modelLoadMs: 0, backend: 'unknown' }

/**
 * 模型只加载一次：整个页面生命周期内复用同一个 GraphModel。
 * 模型约 900 KB，首次加载后由 HTTP 缓存接管。
 *
 * 注意 modelLoadMs 只覆盖「把图读进来」，不含 tfjs 首次建 WebGL 上下文与
 * 编译算子的开销——那笔账落在第一次推理里，所以要靠预热摊掉，别让它
 * 污染 M0 的性能数字。
 */
function getEngine(): Promise<BasicPitch> {
  if (enginePromise === null) {
    const startedAt = performance.now()
    const modelUrl = new URL(MODEL_PATH, document.baseURI).href
    const engine = new BasicPitch(modelUrl)
    enginePromise = engine.model.then(() => {
      engineStats = {
        modelLoadMs: performance.now() - startedAt,
        backend: getBackend(),
      }
      return engine
    }).catch((error: unknown) => {
      enginePromise = null
      throw error
    })
  }
  return enginePromise
}

/**
 * 重采样到 22050 Hz 单声道。
 * OfflineAudioContext 会在渲染时自动混声道并重采样，比手写重采样器可靠。
 */
async function toModelInput(buffer: AudioBuffer): Promise<AudioBuffer> {
  if (buffer.numberOfChannels === 1 && buffer.sampleRate === MODEL_SAMPLE_RATE) {
    return buffer
  }
  const frames = Math.max(Math.ceil(buffer.duration * MODEL_SAMPLE_RATE), 1)
  const ctx = new OfflineAudioContext(1, frames, MODEL_SAMPLE_RATE)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.connect(ctx.destination)
  source.start()
  return ctx.startRendering()
}

let warmupPromise: Promise<void> | null = null

/**
 * 预热：先拿静音跑一遍完整推理，把 tfjs 建 WebGL 上下文、编译算子这些一次性
 * 开销挪到用户真正操作之前。不预热的话，第一段哼唱的耗时会被这笔开销放大十倍
 * （实测 16.7 秒对 1.8 秒），而 M0 要测的是稳态性能。
 *
 * 幂等：同一个页面里重复调用只会真跑一次。
 */
export function warmup(): Promise<void> {
  if (warmupPromise === null) {
    const pending = (async () => {
      const engine = await getEngine()
      const silence = new Float32Array(MODEL_SAMPLE_RATE)
      await engine.evaluateModel(
        silence,
        () => undefined,
        () => undefined,
      )
    })()
    warmupPromise = pending.catch((error: unknown) => {
      // A failed fetch or backend initialization must not poison every retry this session.
      warmupPromise = null
      enginePromise = null
      engineStats = { modelLoadMs: 0, backend: 'unknown' }
      throw error
    })
  }
  return warmupPromise
}

export async function transcribeAudioBuffer(
  buffer: AudioBuffer,
  onProgress?: (ratio: number) => void,
  options: TranscribeOptions = {},
): Promise<TranscribeResult> {
  const engine = await getEngine()
  const input = await toModelInput(buffer)

  /*
   * 进模型之前先过一遍底噪治理（见 @core/denoise）。
   *
   * 只处理这一份拷贝：input 可能是调用方传进来的原始录音，工程里存的、
   * 波形上画的都必须还是没动过的那一版（P5：原声永存）。
   */
  const conditioned = conditionForTranscription(input.getChannelData(0), input.sampleRate)

  // evaluateModel 是分批回调的，每批只给一段结果，必须自己累积
  const frames: number[][] = []
  const onsets: number[][] = []
  const contours: number[][] = []

  const startedAt = performance.now()
  await engine.evaluateModel(
    conditioned.samples,
    (batchFrames, batchOnsets, batchContours) => {
      frames.push(...batchFrames)
      onsets.push(...batchOnsets)
      contours.push(...batchContours)
    },
    (ratio) => onProgress?.(ratio),
  )
  const inferenceMs = performance.now() - startedAt

  // 参数走灵敏度映射。界面会显式传当前滑杆值；不传时用默认灵敏度（同一个常量，见 @core/sensitivity）
  const params = sensitivityToParams(options.sensitivity ?? DEFAULT_SENSITIVITY)
  const mode = options.mode ?? 'onset'

  const onsetNotes = (): RawNote[] => {
    const events: NoteEventTime[] = noteFramesToTime(
      addPitchBendsToNoteEvents(
        contours,
        outputToNotesPoly(frames, onsets, params.onsetThreshold, 0.3, params.minNoteLengthFrames),
      ),
    )
    return events.map(toRawNote)
  }

  let rawNotes: RawNote[]
  if (mode === 'pitch') {
    // 不看起音，只看「音高在哪儿待了多久」。灵敏度映射到置信度门槛：越敏感越愿意接受弱的帧
    rawNotes = notesFromPitchFrames(frames, {
      minConfidence: 0.42 - 0.2 * params.sensitivity,
      minFrames: 3,
      pitchChangeSemitones: 1,
    })
  } else if (mode === 'fuse') {
    // 两路各取所长：起音那路当骨架（准），音高那路只补它没覆盖的时间段（全）。
    // 单用任何一路都不行——纯起音漏三成，纯音高召回只剩四成。
    const backbone = pruneWeakNotes(mergeAdjacentSamePitch(onsetNotes()), {
      minDurationSeconds: 0.06,
      minAmplitude: 0.08,
    })
    const supplement = pruneWeakNotes(
      notesFromPitchFrames(frames, {
        minConfidence: 0.42 - 0.2 * params.sensitivity,
        minFrames: 3,
        pitchChangeSemitones: 1,
      }),
      { minDurationSeconds: 0.03, minAmplitude: 0.12 },
    )
    rawNotes = fuseNoteStreams(backbone, supplement)
  } else {
    rawNotes = onsetNotes()
  }

  // 整理：模型会把一个持续音切成十几个碎片，先合并同音高、再筛掉太弱太短的。
  // 力度阈值放得比默认高：辅音和气声会产出很弱的假音符，真人演唱里这类噪声
  // 是 Precision 的主要杀手（Vocadito 实测）。
  /*
   * 过滤阈值必须跟着取音方式变。
   * onset 出来的音符天然短（一个碎片几十毫秒），要用 60ms 砍掉噪音；
   * pitch 切分是按「段」给的，4 帧只有 46ms——沿用 60ms 会把刚切出来的音全扔了，
   * 实测召回直接掉到 42%。这一层不能用同一套尺子。
   */
  /*
   * 吵的录音先过一道复核再整理：降噪之后模型偶尔还会「顺着旋律编」出一个音，
   * 回到处理后的音频里量一下那个音高上还有没有东西、力度够不够。先筛再合并，
   * 否则一个鬼音夹在两个同音高的碎片中间，会把它们挡住、合不起来（实测：G4
   * 被 220 Hz 的鬼音切成三段）。干净的录音这一步整个跳过——「现在还行」的
   * 那条路径一点不动。
   */
  /*
   * 力度门槛要看「音频是怎么来的」。
   *
   * 降噪后的录音：鬼音在 0.3 上下、真旋律在 0.8 上下，0.5 这条线分得很开。
   * 分离后的人声轨：整条链路上电平被压过（实测人声比原混音低 1~4dB），
   * 真旋律的力度普遍掉到 0.35~0.45，还按 0.5 砍会把一半真音当成鬼音删掉
   * ——实测 21 个音被砍到 12 个。所以这一档只留 0.25 兜底，主要靠「那个频点上
   * 还有没有声音」来判断。
   *
   * 低音区（MIDI 52 及以下）单独一档 0.35：哼唱的低音本来就轻，真旋律力度
   * 实测 0.34~0.49，用中音区的 0.5 会把整段低音删光（161 条真人录音对照
   * pyin 核出来的，见 D-016）。分离轨那一档已经是 0.25，取更小的那个。
   */
  const amplitudeFloor = options.forceVerify === true ? 0.25 : 0.5
  const consistent =
    (conditioned.noise.denoised || options.forceVerify === true) && rawNotes.length > 0
      ? pruneNotesBelowNoise(
          rawNotes,
          conditioned.samples,
          input.sampleRate,
          measureNoise(conditioned.samples, input.sampleRate).floorDb,
          { minAmplitude: amplitudeFloor, lowMinAmplitude: Math.min(amplitudeFloor, 0.35) },
        )
      : rawNotes

  const modelNotes = dropUnsingableNotes(
    mode === 'fuse'
      ? consistent
      : pruneWeakNotes(mergeAdjacentSamePitch(consistent), {
          minDurationSeconds: mode === 'pitch' ? 0.03 : 0.06,
          minAmplitude: mode === 'pitch' ? 0.12 : 0.08,
        }),
  )
  let notes = modelNotes
  if (options.fillStablePitchGaps === true) {
    const stablePitchNotes = detectStablePitchNotes(
      conditioned.samples,
      input.sampleRate,
      conditioned.noise.signalDb,
    )
    const withoutHarmonicArtifacts = removeHarmonicArtifacts(modelNotes, stablePitchNotes)
    notes = dropUnsingableNotes(fillPitchGaps(withoutHarmonicArtifacts, stablePitchNotes))
  }

  return {
    notes,
    rawCount: rawNotes.length,
    inferenceMs,
    audioMs: input.duration * 1000,
    engine: engineStats,
    params,
    mode,
    noise: conditioned.noise,
  }
}

function toRawNote(event: NoteEventTime): RawNote {
  return {
    startSeconds: event.startTimeSeconds,
    durSeconds: event.durationSeconds,
    midi: event.pitchMidi,
    amplitude: event.amplitude,
  }
}
