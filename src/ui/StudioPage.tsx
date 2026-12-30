/**
 * 工作台：多轨时间轴。
 *
 * 这是 humblox 的主界面。和 SingPage（一次哼一段的极简入口）的区别：
 * 这里是**拼**的地方——哼出来的每一段变成时间轴上一块积木，
 * 可以拖动、复制、拉长循环，每条轨可以换不同音色。
 *
 * 三条设计约束：
 * - P3：界面上不出现调性、音阶、BPM、小节这些词。轨道叫「主旋律/和声/低音」，
 *   音色按心情分组，时间轴只有秒。
 * - P5：原始录音永存。拖来拖去只是改片段的位置，音频本身不动。
 * - P6：主操作只有「播」和「录」两个，音色面板默认收起。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  MIN_CLIP_SEC,
  clampStartSec,
  clipInstrumentId,
  scheduleTimeline,
  snapSec,
  timelineDurationSec,
  type Track,
  type TrackClip,
} from '@core/timeline'
import { parseProjectText, serializeProject } from '@storage/projectFile'
import { createAudioMonitor, type AudioMonitor } from '@audio/audioMonitor'
import {
  describeMicError,
  isEmbeddedWebView,
  openMicrophone,
  probeMicrophoneEnv,
} from '@audio/microphone'
import {
  DEFAULT_INSTRUMENT_ID,
  INSTRUMENTS,
  findInstrument,
  isInstrumentLoaded,
  playInstrument,
  type InstrumentPlayback,
} from '@audio/instruments'
import { playTimeline, type TimelinePlayback } from '@audio/timelinePlayback'
import { encodeMidi } from '@core/midi'
import { DEFAULT_SENSITIVITY } from '@core/sensitivity'
import { NOISY_SNR_DB } from '@core/denoise'
import { SEPARATION_SAMPLE_RATE, isSeparationSupported } from '@core/separate'
import { resampleToModelInput, separateVocals, splitStereo } from '@audio/separateClient'
import { renderTimeline, renderToWav } from '@audio/render'
import { extractWaveform, type WaveformData } from '@core/waveform'
import {
  analyzeSource,
  DEFAULT_GROOVE,
  fitSourceNotes,
  GROOVE_MAX,
  GROOVE_MIN,
} from '@core/fit'
import type { MusicalKey } from '@core/theory'
import type { RawNote } from '@core/types'
import { transcribeAudioBuffer, warmup } from '@transcribe/basicPitch'
import { downloadBlob, todayStamp } from './download'
import {
  appendSource,
  clearProject,
  countClips,
  emptyProject,
  loadProject,
  saveProject,
  sourceMap,
  updateSource,
  type ProjectFileV2,
  type ProjectSource,
} from '@storage/projectStore'
import { SpectrumMeter } from './SpectrumMeter'
import { WaveformNotes } from './WaveformNotes'
import { TRACK_HEAD_WIDTH, TRACK_HEIGHT, TimelineRuler, TrackLane } from './TrackLane'

type Stage = 'idle' | 'requesting' | 'recording' | 'working'

/** 刚录完的一段。留在控制台下面，让人马上看见波形和音符。 */
interface LastTake {
  sourceId: string
  waveform: WaveformData
  notes: RawNote[]
  durationSec: number
  instrumentId: string
}

/** 录音转 base64，给开发期落盘用 */
async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

/** 录到这么久自动停 */
const AUTO_STOP_SEC = 20

/** 整首歌的调（界面上叫「感觉：明亮 / 忧郁」）：存过用存的，没存过按第一段有分析的录音推 */
function effectiveSongKey(file: ProjectFileV2 | null): MusicalKey | null {
  if (file === null) return null
  if (file.songKey !== undefined) return file.songKey
  const withAnalysis = file.sources.find((source) => source.analysis !== undefined)
  return withAnalysis?.analysis?.key ?? null
}

/** 把工程里所有录音按整首歌的调与「整齐 / 自然」重算一遍；从 rawNotes 重算，不叠着改 */
function refitSources(file: ProjectFileV2, songKey: MusicalKey, groove: number): ProjectFileV2 {
  return {
    ...file,
    songKey,
    groove,
    sources: file.sources.map((source) => {
      const rawNotes = source.rawNotes ?? source.notes
      const analysis = source.analysis ?? analyzeSource(rawNotes)
      return { ...source, notes: fitSourceNotes(rawNotes, analysis, songKey, groove) }
    }),
  }
}
/** 每秒多少像素。放大一点才看得清音符，太密了就横向滚 */
const PX_PER_SEC = 46

export function StudioPage(): React.JSX.Element {
  const [project, setProject] = useState<ProjectFileV2 | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [message, setMessage] = useState('')
  const [recordSec, setRecordSec] = useState(0)
  const [peakLevel, setPeakLevel] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [lastTake, setLastTake] = useState<LastTake | null>(null)
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [instrumentId, setInstrumentId] = useState(DEFAULT_INSTRUMENT_ID)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sensitivity, setSensitivity] = useState(DEFAULT_SENSITIVITY)
  const [silentWarning, setSilentWarning] = useState(false)
  /** 刚才这段录音的环境底噪太高。和「没收到声音」不同，这个还有救：靠近一点再哼 */
  const [noiseWarning, setNoiseWarning] = useState(false)
  /**
   * 深度清洗的进度。null 表示没在跑。
   * 这个操作慢（10 秒的哼唱约 6 秒，第一次还要下 158MB 模型），必须让人看得见
   * 它到底在干什么，否则会被当成卡死。
   */
  const [cleanJob, setCleanJob] = useState<{
    phase: 'download' | 'run'
    ratio: number
    detail: string
  } | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  /** 录音中的实时监控器，频谱靠它画。放 state 是因为 canvas 每帧读它 */
  const [monitor, setMonitor] = useState<AudioMonitor | null>(null)
  /** 录音期间是否把麦克风静音。静音不是暂停：录音器照跑，录进去的是静音段 */
  const [micMuted, setMicMuted] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  /** 「更多」菜单：片段架、导入、撤销、清空都收在这里，底部常驻按钮才不超 5 个 */
  const [moreOpen, setMoreOpen] = useState(false)
  const [shelfOpen, setShelfOpen] = useState(false)
  /** 片段架上正在改名的录音 id。null 表示没有在改名 */
  const [renamingSourceId, setRenamingSourceId] = useState<string | null>(null)
  const [sourceNameDraft, setSourceNameDraft] = useState('')
  /** 片段架的波形缩略图。解码是按需做的，缓存起来，翻来翻去不重算 */
  const [shelfWaveforms, setShelfWaveforms] = useState<Record<string, WaveformData>>({})
  /** 刚做完可撤销的操作时，底部出现一条带「撤销」的提示 */
  const [undoToast, setUndoToast] = useState<string | null>(null)
  const [undoCount, setUndoCount] = useState(0)
  const [engineFailed, setEngineFailed] = useState(false)
  const [transcribeRetryAvailable, setTranscribeRetryAvailable] = useState(false)
  /** 可用的麦克风列表。没授权时浏览器会隐藏设备名，只能显示序号 */
  const [micDevices, setMicDevices] = useState<Array<{ deviceId: string; label: string }>>([])
  const [deviceId, setDeviceId] = useState('')

  const recorderRef = useRef<MediaRecorder | null>(null)
  /** 录音中的音轨。静音开关直接切 track.enabled，MediaRecorder 照录（录到的是静音） */
  const activeStreamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const monitorRef = useRef<AudioMonitor | null>(null)
  const tickerRef = useRef<number | null>(null)
  const autoStopRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)
  /** 整段录音的峰值保持。时实读 audioMonitor.peak() 拿到的是瞬时值，
   *  刚好落在过零点就会被判成「没收到声音」，误报就是这么来的。 */
  const peakHoldRef = useRef(0)
  const playbackRef = useRef<TimelinePlayback | null>(null)
  /** 单独试听某一块/刚录的这段时，不走时间轴播放头 */
  const previewRef = useRef<InstrumentPlayback | null>(null)
  const rafRef = useRef<number | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const pxPerSecRef = useRef(PX_PER_SEC)
  const instrumentIdRef = useRef(DEFAULT_INSTRUMENT_ID)
  const sensitivityRef = useRef(DEFAULT_SENSITIVITY)
  const projectRef = useRef<ProjectFileV2 | null>(null)
  /** 深度清洗的取消入口。Worker 在跑的时候只有 terminate 能真正停下它 */
  const cleanCancelRef = useRef<(() => void) | null>(null)
  /** 录音是在回调里触发的，读 state 会拿到旧值 */
  const deviceIdRef = useRef('')
  /**
   * 撤销栈。存的是每次编辑前的工程快照（null 表示当时还没有工程）。
   * 只在内存里：刷新页面就清空。P5 要求操作可撤销，M2 的底线是删除和清空能找回。
   */
  const undoStackRef = useRef<Array<ProjectFileV2 | null>>([])
  /** 改名时按 Esc 取消，blur 不应再提交一次 */
  const cancelRenameRef = useRef(false)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const failedAudioRef = useRef<Blob | null>(null)

  projectRef.current = project

  const prepareEngine = useCallback(() => {
    setEngineReady(false)
    setEngineFailed(false)
    void warmup().then(
      () => setEngineReady(true),
      () => setEngineFailed(true),
    )
  }, [])

  // 拿一次麦克风列表。机器上常有多个输入（内置麦、耳麦、虚拟设备），
  // 选错那个的表现就是「怎么哼都没反应」，所以这个下拉必须有
  useEffect(() => {
    let active = true
    void probeMicrophoneEnv().then((env) => {
      if (active) setMicDevices(env.devices)
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    prepareEngine()
  }, [prepareEngine])

  useEffect(() => {
    let active = true
    void loadProject().then((file) => {
      if (!active) return
      setProject(file)
      const lastTrack = file?.tracks[file.tracks.length - 1]
      if (lastTrack !== undefined) {
        setInstrumentId(lastTrack.instrumentId)
        instrumentIdRef.current = lastTrack.instrumentId
      }
    })
    return () => {
      active = false
    }
  }, [])

  // 片段架打开时才解码波形缩略图；解码过就缓存，反复开关不重算
  useEffect(() => {
    if (!shelfOpen || project === null) return
    const missing = project.sources.filter((source) => shelfWaveforms[source.id] === undefined)
    if (missing.length === 0) return

    let active = true
    void (async () => {
      for (const source of missing) {
        try {
          const decodeCtx = new AudioContext()
          let decoded: AudioBuffer
          try {
            decoded = await decodeCtx.decodeAudioData(await source.audio.arrayBuffer())
          } finally {
            void decodeCtx.close()
          }
          if (!active) return
          const waveform = extractWaveform(decoded)
          setShelfWaveforms((previous) => ({ ...previous, [source.id]: waveform }))
        } catch {
          // 缩略图只是装饰，解不出来也不挡试听和删除
        }
      }
    })()
    return () => {
      active = false
    }
  }, [project, shelfOpen, shelfWaveforms])

  useEffect(() => {
    return () => {
      stopTicker()
      stopMonitor()
      playbackRef.current?.stop()
      previewRef.current?.stop()
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  const stopTicker = useCallback(() => {
    if (tickerRef.current !== null) {
      window.clearInterval(tickerRef.current)
      tickerRef.current = null
    }
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current)
      autoStopRef.current = null
    }
  }, [])

  const stopMonitor = useCallback(() => {
    monitorRef.current?.stop()
    monitorRef.current = null
    setMonitor(null)
    stopTicker()
  }, [stopTicker])

  /** 播放头：每帧直接改 DOM，不走 React，不然整条时间轴跟着重渲染会掉帧。 */
  const startPlayheadLoop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    const tick = (): void => {
      const playback = playbackRef.current
      if (playback === null) return
      const position = playback.positionSec()
      if (playheadRef.current !== null) {
        playheadRef.current.style.transform = `translateX(${position * pxPerSecRef.current}px)`
      }

      /*
       * 高亮此刻正在响的块。播放头是贯穿所有轨道的竖线，扫过任何一轨的块
       * 都会发声——不标出来的话，用户盯着一条轨看，另一轨的声音就成了
       * 「没块的地方冒出来的音」。这反馈直接来自实际使用。
       */
      for (const node of document.querySelectorAll('[data-testid="clip-block"]')) {
        const start = Number(node.getAttribute('data-start-sec'))
        const dur = Number(node.getAttribute('data-duration-sec'))
        node.classList.toggle('playing', position >= start && position < start + dur)
      }

      if (!playback.isPlaying()) {
        for (const node of document.querySelectorAll('[data-testid="clip-block"].playing')) {
          node.classList.remove('playing')
        }
        setPlaying(false)
        playbackRef.current = null
        setMessage('播完了。拖一拖积木，或者再哼一段。')
        return
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [])

  const stopPreview = useCallback(() => {
    previewRef.current?.stop()
    previewRef.current = null
  }, [])

  /**
   * 撤销栈。存的是每次编辑前的工程快照（null 表示当时还没有工程）。
   * 只在内存里：刷新页面就清空。P5 要求操作可撤销，M2 的底线是删除和清空能找回。
   */
  const pushUndo = useCallback((file: ProjectFileV2 | null) => {
    const stack = undoStackRef.current
    stack.push(file)
    // 只留最近 30 步，避免长时间编辑把整份录音一直攥在内存里
    if (stack.length > 30) stack.shift()
    setUndoCount(stack.length)
  }, [])

  /**
   * 单独试听一段音符。换音色、试听一块、录完回放都走这里。
   * 不启动播放头，也不把整首歌一起放——用户要听的是「这一块换了音色之后什么样」。
   */
  const previewNotes = useCallback(
    (notes: readonly RawNote[], instrumentId: string, volume = 0.55): InstrumentPlayback | null => {
      stopPreview()
      if (notes.length === 0) return null
      const playback = playInstrument(notes, { instrumentId, volume })
      previewRef.current = playback
      return playback
    },
    [stopPreview],
  )

  const stopPlayback = useCallback(() => {
    stopPreview()
    playbackRef.current?.stop()
    playbackRef.current = null
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (playheadRef.current !== null) {
      playheadRef.current.style.transform = 'translateX(0px)'
    }
    for (const node of document.querySelectorAll('[data-testid="clip-block"].playing')) {
      node.classList.remove('playing')
    }
    setPlaying(false)
  }, [stopPreview])

  const playAll = useCallback(() => {
    const file = projectRef.current
    if (file === null || file.tracks.length === 0) {
      setMessage('还没有声音，先哼一段。')
      return
    }
    stopPlayback()
    const playback = playTimeline(file.tracks, sourceMap(file.sources))
    if (playback.durationSec <= 0) {
      setMessage('时间轴上还没有内容。')
      return
    }
    playbackRef.current = playback
    setPlaying(true)
    setMessage('播放中')
    startPlayheadLoop()
    void playback.ready
      .then(() => {
        const names = playback.instrumentIds
          .map((id) => findInstrument(id)?.name ?? id)
          .join('、')
        setMessage(`播放中 · ${names}`)
      })
      .catch((error: unknown) => {
        setPlaying(false)
        setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }, [startPlayheadLoop, stopPlayback])

  const runTranscribe = useCallback(async (blob: Blob) => {
    setStage('working')
    setTranscribeRetryAvailable(false)
    failedAudioRef.current = null
    setMessage('正在读取录音……')
    try {
      const data = await blob.arrayBuffer()
      const decodeCtx = new AudioContext()
      let decoded: AudioBuffer
      try {
        decoded = await decodeCtx.decodeAudioData(data)
      } finally {
        void decodeCtx.close()
      }

      setMessage('正在识别旋律……0%')
      let lastProgressMark = -10
      const result = await transcribeAudioBuffer(decoded, (ratio) => {
        const safeRatio = Number.isFinite(ratio) ? Math.min(Math.max(ratio, 0), 1) : 0
        const percent = Math.round(safeRatio * 100)
        const progressMark = Math.floor(percent / 10) * 10
        if (progressMark <= lastProgressMark) return
        lastProgressMark = progressMark
        setMessage(`正在识别旋律……${progressMark}%`)
      }, {
        sensitivity: sensitivityRef.current,
        fillStablePitchGaps: true,
      })
      setMessage('正在整理识别结果……')
      const waveform = extractWaveform(decoded)
      // 底噪高过这条线就不是「哼得含糊」，而是环境在响——两种建议不一样
      const tooNoisy = result.noise.snrDb < NOISY_SNR_DB
      setNoiseWarning(tooNoisy)

      if (result.notes.length === 0) {
        setLastTake({
          sourceId: '',
          waveform,
          notes: [],
          durationSec: decoded.duration,
          instrumentId: instrumentIdRef.current,
        })
        setStage('idle')
        setMessage(
          tooNoisy
            ? '没听出旋律。刚才能听到的底噪快盖过你的哼唱了，靠近麦克风一点，或者换个安静的地方。'
            : '没听出旋律。把灵敏度往右拉一点，或者再哼一次。',
        )
        return
      }

      const analysis = analyzeSource(result.notes)
      const songKey = effectiveSongKey(projectRef.current) ?? analysis.key
      const groove = projectRef.current?.groove ?? DEFAULT_GROOVE
      const fittedNotes = fitSourceNotes(result.notes, analysis, songKey, groove)

      const source: ProjectSource = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        durationSec: decoded.duration,
        audio: blob,
        audioType: blob.type,
        notes: fittedNotes,
        rawNotes: result.notes,
        analysis,
        sensitivity: sensitivityRef.current,
        transcribe: {
          rawCount: result.rawCount,
          inferenceMs: result.inferenceMs,
          backend: result.engine.backend,
        },
      }

      let next = await appendSource(source, { instrumentId: instrumentIdRef.current })
      // 第一段录音顺手把整首歌的调与整齐度记进工程
      if (next.songKey === undefined) {
        next = { ...next, songKey, groove }
        await saveProject(next)
      }
      // 录音也是一次编辑：撤销要能把这段新内容收回去
      pushUndo(projectRef.current)
      setUndoToast(null)
      setProject(next)

      /*
       * 开发期把这一段的原始音频和转谱结果打到项目目录。
       * 页面的工程数据存在 IndexedDB 里，我在外面读不到——用户说「漏了很多音」时，
       * 手里没有一段真实录音，只能拿公开数据集猜。有了这条通道就能直接看。
       *
       * 只在开发服务器下发，并且必须用 import.meta.env.DEV 挡住：
       * 生产构建里这段会被整段去掉，录音不会以任何形式离开浏览器。
       * 「音频不上传」是产品承诺，不能指望静态站上端点 404 来兜——
       * 2026-12-01 验收时抓到过生产版每次录音都往 /__studio/save 发一次请求。
       */
      if (import.meta.env.DEV) {
        void (async () => {
          try {
            const audioBase64 = await blobToBase64(blob)
            await fetch('/__studio/save', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                durationSec: decoded.duration,
                sensitivity: sensitivityRef.current,
                mode: result.mode,
                params: result.params,
                rawCount: result.rawCount,
                inferenceMs: result.inferenceMs,
                backend: result.engine.backend,
                // 底噪画像：出现「一堆假音」时，先看这一段有没有录到环境噪声
                noise: result.noise,
                audioBase64,
                notes: result.notes,
              }),
            })
          } catch {
            // 落盘失败不影响使用，忽略
          }
        })()
      }
      const added = next.tracks[next.tracks.length - 1]
      const addedClip = added?.clips[added.clips.length - 1]
      if (addedClip !== undefined) setSelectedClipId(addedClip.id)
      // 新块多半接在时间轴末尾，把它滚进视野，不然录完像什么都没发生
      if (addedClip !== undefined) {
        // 新块多半接在时间轴末尾，下一帧把它滚进视野，不然录完像什么都没发生
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            document
              .querySelector(`[data-clip-id="${addedClip.id}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
          })
        })
      }
      setLastTake({
        sourceId: source.id,
        waveform,
        notes: fittedNotes,
        durationSec: decoded.duration,
        instrumentId: instrumentIdRef.current,
      })
      setStage('idle')
      failedAudioRef.current = null
      const instrumentId = instrumentIdRef.current
      const instrumentName = findInstrument(instrumentId)?.name ?? '音色'
      const blockMessage = `${fittedNotes.length} 个音，已经成块了。拖到别的位置，或者再哼一段。`
      setMessage(isInstrumentLoaded(instrumentId) ? blockMessage : `正在准备${instrumentName}……`)

      // 只回放刚录的这块，不把整首歌一起放——不然听到的是别的块的旧音色，
      // 会以为「刚换的音色没生效」
      stopPlayback()
      const playback = previewNotes(fittedNotes, instrumentId)
      void playback?.ready
        .then(() => setMessage(blockMessage))
        .catch((error: unknown) => {
          setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
        })
    } catch (error) {
      setStage('idle')
      failedAudioRef.current = blob
      setTranscribeRetryAvailable(true)
      setMessage('转谱没完成。原录音还在，可以重试识别。')
      if (import.meta.env.DEV) console.error('转谱失败', error)
    }
  }, [previewNotes, pushUndo, stopPlayback])

  /**
   * 深度清洗：把这段录音的人声轨分离出来，重新转一次谱。
   *
   * 为什么值得为它单独开一条又慢又要下载模型的路径：12dB 信噪比的真实录音，
   * 现有管道只认得出 59% 的音，分离之后能到 91%（2026-12-05 实测，见 D-015）。
   * 瓶颈是漏检不是假音，所以这一步是「补回来」而不是「删干净」。
   *
   * 原始 audio 不覆盖，只换 notes——清洗结果只是这段录音的另一种解释。
   */
  const deepCleanLastTake = useCallback(async () => {
    const take = lastTake
    const file = projectRef.current
    const source = take === null ? undefined : file?.sources.find((item) => item.id === take.sourceId)
    if (take === null || source === undefined) {
      setMessage('先哼一段，再清洗。')
      return
    }
    if (!isSeparationSupported()) {
      setMessage('这台浏览器没有 WebGPU，跑不动人声分离。换新版 Chrome 或 Edge 再试。')
      return
    }

    setCleanJob({ phase: 'download', ratio: 0, detail: '' })
    setMessage('正在准备人声模型……')
    const before = source.notes.length
    try {
      // 模型固定吃 44.1k 双声道，所以在 44.1k 的上下文里解码，省掉一次我们自己写的重采样
      const decodeCtx = new AudioContext({ sampleRate: SEPARATION_SAMPLE_RATE })
      let decoded: AudioBuffer
      try {
        decoded = await decodeCtx.decodeAudioData(await source.audio.arrayBuffer())
      } finally {
        void decodeCtx.close()
      }

      const { left, right } = splitStereo(decoded)
      const handle = separateVocals(left, right, (progress) => {
        setCleanJob({ phase: progress.phase, ratio: progress.ratio, detail: progress.detail })
        setMessage(
          progress.phase === 'download'
            ? `第一次用要下载人声模型，${progress.detail}`
            : `正在把人声从噪声里捞出来，${progress.detail}`,
        )
      })
      cleanCancelRef.current = handle.cancel

      const vocals = await handle.promise
      cleanCancelRef.current = null

      setCleanJob({ phase: 'run', ratio: 1, detail: '' })
      setMessage('清洗完了，正在重新听懂……')
      const mono = await resampleToModelInput(
        vocals.getChannelData(0),
        vocals.getChannelData(1),
        vocals.sampleRate,
        22050,
      )

      /*
       * forceVerify 不能省。分离之后这段音频看起来干净（SNR 能到 40dB 以上），
       * 按默认规则会旁路复核，可残留的机器音照样能骗出假音——实测合成夹具上
       * 就多出两个 A3。清洗过的一律复核。
       */
      const result = await transcribeAudioBuffer(mono, undefined, {
        sensitivity: source.sensitivity ?? sensitivityRef.current,
        forceVerify: true,
        fillStablePitchGaps: true,
      })

      const analysis = analyzeSource(result.notes)
      const songKeyNow = effectiveSongKey(projectRef.current) ?? analysis.key
      const grooveNow = projectRef.current?.groove ?? DEFAULT_GROOVE
      const fittedNotes = fitSourceNotes(result.notes, analysis, songKeyNow, grooveNow)
      const next = await updateSource(source.id, {
        notes: fittedNotes,
        rawNotes: result.notes,
        analysis,
        cleaned: true,
        transcribe: {
          rawCount: result.rawCount,
          inferenceMs: result.inferenceMs,
          backend: `${result.engine.backend}+htdemucs`,
        },
      })
      pushUndo(projectRef.current)
      setUndoToast(null)
      setProject(next)
      setLastTake((previous) =>
        previous === null || previous.sourceId !== source.id
          ? previous
          : { ...previous, notes: fittedNotes },
      )
      setNoiseWarning(result.noise.snrDb < NOISY_SNR_DB)
      setMessage(
        `深度清洗后认到 ${fittedNotes.length} 个音（原来是 ${before} 个）。原始录音没动，随时可以删掉这一段重录。`,
      )
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === '已取消'
          ? '已取消深度清洗。'
          : `深度清洗没成功：${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      setCleanJob(null)
      cleanCancelRef.current = null
    }
  }, [lastTake, pushUndo])

  const startRecording = useCallback(async () => {
    setSilentWarning(false)
    setNoiseWarning(false)
    setStage('requesting')
    setMessage('正在连接麦克风。请在浏览器提示中允许使用。')
    stopPlayback()
    try {
      const stream = await openMicrophone(deviceIdRef.current === '' ? undefined : deviceIdRef.current)
      setMessage('麦克风已连接，正在准备录音……')
      activeStreamRef.current = stream
      setMicMuted(false)
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      startedAtRef.current = performance.now()

      const audioMonitor = createAudioMonitor(stream)
      monitorRef.current = audioMonitor
      setMonitor(audioMonitor)
      setPeakLevel(0)

      peakHoldRef.current = 0
      tickerRef.current = window.setInterval(() => {
        const sec = (performance.now() - startedAtRef.current) / 1000
        setRecordSec(sec)
        const peak = audioMonitor.peak()
        if (peak > peakHoldRef.current) peakHoldRef.current = peak
        setPeakLevel(peakHoldRef.current)
      }, 100)

      autoStopRef.current = window.setTimeout(() => recorder.stop(), AUTO_STOP_SEC * 1000)

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }

      recorder.onstop = () => {
        const recordedSec = (performance.now() - startedAtRef.current) / 1000
        // 用峰值保持，不用瞬时值
        const finalPeak = peakHoldRef.current
        stopMonitor()
        for (const item of stream.getTracks()) item.stop()
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })

        if (blob.size === 0 || recordedSec < 0.4) {
          setStage('idle')
          setMessage('刚才太短了，再哼长一点。')
          return
        }
        if (finalPeak < 0.002) setSilentWarning(true)
        void runTranscribe(blob)
      }

      recorder.start()
      setStage('recording')
      setRecordSec(0)
    } catch (error) {
      stopMonitor()
      setStage('idle')
      setMessage(describeMicError(error))
    }
  }, [runTranscribe, stopMonitor, stopPlayback])

  /**
   * 录音中途静音麦克风。走的是音轨的 enabled 开关：MediaRecorder 不停、
   * 时长连续，静音期间录进去的是真正的静音段——比暂停/裁剪简单可靠得多。
   * 静音时频谱和电平一起塌下去，用户能亲眼确认「现在录不到我的声音」。
   */
  const toggleMicMute = useCallback(() => {
    setMicMuted((previous) => {
      const next = !previous
      for (const track of activeStreamRef.current?.getAudioTracks() ?? []) {
        track.enabled = !next
      }
      return next
    })
  }, [])

  const handleMainButton = useCallback(() => {
    if (stage === 'recording') {
      recorderRef.current?.stop()
      return
    }
    if (stage === 'requesting' || stage === 'working' || engineFailed) return
    void startRecording()
  }, [engineFailed, stage, startRecording])

  /* ---------- 工程编辑 ---------- */

  /**
   * 所有编辑共用：以界面上的状态为准改，改完**整体**写库。
   *
   * 之前的做法是「乐观更新 + 后台读-改-写」，听着稳妥，实际有个致命竞态：
   * 连续拖两次积木，第二次的读库发生在第一次写库之前，读到的还是旧数据——
   * 写回去就把第一次的修改抹掉了，UI 再被写库回调拉回去。用户看到的就是
   * 「拖了又弹回去」「怎么拖都不变」，播放自然还是原来的排队顺序。
   *
   * 整体写就简单了：最后写的总是包含全部修改的那份。
   * 每次编辑前把旧工程压进撤销栈——删除、清空、导入都能原样找回。
   */
  const applyEdit = useCallback(
    (editor: (current: ProjectFileV2) => ProjectFileV2): void => {
      const current = projectRef.current
      if (current === null) return
      pushUndo(current)
      setUndoToast(null)
      const next = editor(current)
      setProject(next)
      void saveProject(next)
    },
    [pushUndo],
  )

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current
    const snapshot = stack.pop()
    if (snapshot === undefined) return
    setUndoCount(stack.length)
    setUndoToast(null)
    setSelectedClipId(null)
    stopPlayback()
    setLastTake((previous) =>
      previous !== null &&
      snapshot !== null &&
      snapshot.sources.some((source) => source.id === previous.sourceId)
        ? previous
        : null,
    )

    if (snapshot === null) {
      void clearProject().then(() => {
        setProject(null)
        setMessage('已撤销。')
      })
      return
    }

    setProject(snapshot)
    void saveProject(snapshot)
    setMessage('已撤销，回到上一步。')
  }, [stopPlayback])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return
      if (event.key.toLowerCase() !== 'z') return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      handleUndo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleUndo])

  const handleMoveClip = useCallback(
    (trackId: string, clipId: string, startSec: number) => {
      const finalStart = clampStartSec(snapSec(startSec))
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.map((track) =>
          track.id === trackId
            ? {
                ...track,
                clips: track.clips.map((clip) =>
                  clip.id === clipId ? { ...clip, startSec: finalStart } : clip,
                ),
              }
            : track,
        ),
      }))
    },
    [applyEdit],
  )

  /** 拉长片段。超过原录音长度就自动循环——这是「一段旋律重复四遍」的做法。 */
  const handleResizeClip = useCallback(
    (trackId: string, clipId: string, durationSec: number) => {
      const finalDuration = Math.max(snapSec(durationSec), MIN_CLIP_SEC)
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.map((track) =>
          track.id === trackId
            ? {
                ...track,
                clips: track.clips.map((clip) =>
                  clip.id === clipId ? { ...clip, durationSec: finalDuration } : clip,
                ),
              }
            : track,
        ),
      }))
    },
    [applyEdit],
  )

  const handleDuplicateClip = useCallback(
    (trackId: string, clipId: string) => {
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.map((track) => {
          if (track.id !== trackId) return track
          const found = track.clips.find((clip) => clip.id === clipId)
          if (found === undefined) return track
          const copy: TrackClip = {
            ...found,
            id: crypto.randomUUID(),
            startSec: found.startSec + found.durationSec,
          }
          return { ...track, clips: [...track.clips, copy] }
        }),
      }))
    },
    [applyEdit],
  )

  /** 只听选中的这一块，用它自己的音色。 */
  const handlePreviewClip = useCallback(
    (clipId: string) => {
      const file = projectRef.current
      if (file === null) return
      const found = findClip(file.tracks, clipId)
      if (found === null) return
      const source = sourceMap(file.sources).get(found.clip.sourceId)
      if (source === undefined || source.notes.length === 0) {
        setMessage('这块里还没有能听的音。')
        return
      }
      stopPlayback()
      const instrumentId = clipInstrumentId(found.track, found.clip)
      const name = findInstrument(instrumentId)?.name ?? '这块'
      const playback = previewNotes(source.notes, instrumentId, 0.55 * found.track.gain)
      setMessage(isInstrumentLoaded(instrumentId) ? `${name}，只听这块` : `正在准备${name}……`)
      void playback?.ready
        .then(() => setMessage(`${name}，只听这块`))
        .catch((error: unknown) => {
          setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
        })
    },
    [previewNotes, stopPlayback],
  )

  /** 刚录的这段还没听够时，单独再放一遍。音色跟着它在时间轴上的那块走。 */
  const handlePreviewTake = useCallback(() => {
    if (lastTake === null) return
    const file = projectRef.current
    let instrumentId = lastTake.instrumentId
    if (file !== null) {
      const found = findClipBySource(file.tracks, lastTake.sourceId)
      if (found !== null) instrumentId = clipInstrumentId(found.track, found.clip)
    }
    stopPlayback()
    const playback = previewNotes(lastTake.notes, instrumentId)
    setMessage(isInstrumentLoaded(instrumentId) ? '再听一遍刚录的' : '正在准备音色……')
    void playback?.ready
      .then(() => setMessage('再听一遍刚录的'))
      .catch((error: unknown) => {
        setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }, [lastTake, previewNotes, stopPlayback])

  const handleRemoveClip = useCallback(
    (trackId: string, clipId: string) => {
      stopPreview()
      setSelectedClipId(null)
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks
          .map((track) =>
            track.id === trackId
              ? { ...track, clips: track.clips.filter((clip) => clip.id !== clipId) }
              : track,
          )
          .filter((track) => track.clips.length > 0),
      }))
      setUndoToast('已删掉这一块')
      setMessage('删掉了。想找回来就点「撤销」。')
    },
    [applyEdit, stopPreview],
  )

  const handleToggleMute = useCallback(
    (trackId: string, muted: boolean) => {
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.map((track) =>
          track.id === trackId ? { ...track, muted } : track,
        ),
      }))
    },
    [applyEdit],
  )

  const handleRemoveTrack = useCallback(
    (track: Track) => {
      if (!window.confirm(`删掉「${track.name}」？这条轨上的积木会一起消失。`)) return
      setSelectedClipId(null)
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.filter((item) => item.id !== track.id),
      }))
      setUndoToast(`已删掉「${track.name}」`)
      setMessage('整条轨删掉了，录音还在片段架里，随时能找回来。')
    },
    [applyEdit],
  )

  /**
   * 换音色。
   *
   * 选中一块时只改这一块，并且只试听这一块——以前改的是整条轨、重播整首歌，
   * 用户听到开头另一条轨的旧音色，就会以为「换了没生效」。
   * 没选中块时只记成「下次录音用」，不回头改已有的块。
   */
  const handleInstrumentChange = useCallback(
    (id: string) => {
      setPaletteOpen(false)
      const name = findInstrument(id)?.name ?? '新音色'
      const current = projectRef.current
      const found =
        current !== null && selectedClipId !== null
          ? findClip(current.tracks, selectedClipId)
          : null

      if (current !== null && found !== null) {
        setInstrumentId(id)
        instrumentIdRef.current = id
        const next: ProjectFileV2 = {
          ...current,
          tracks: current.tracks.map((track) =>
            track.id === found.track.id
              ? {
                  ...track,
                  clips: track.clips.map((clip) =>
                    clip.id === found.clip.id ? { ...clip, instrumentId: id } : clip,
                  ),
                }
              : track,
          ),
        }
        applyEdit(() => next)
        stopPlayback()

        const source = sourceMap(current.sources).get(found.clip.sourceId)
        if (source !== undefined && source.notes.length > 0) {
          const playback = previewNotes(source.notes, id, 0.55 * found.track.gain)
          setMessage(isInstrumentLoaded(id) ? `${name}，听听这块` : `正在准备${name}……`)
          void playback?.ready
            .then(() => setMessage(`${name}，听听这块`))
            .catch((error: unknown) => {
              setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
            })
        } else {
          setMessage(`这块换成${name}`)
        }
        return
      }

      setInstrumentId(id)
      instrumentIdRef.current = id
      setMessage(`下次录音用${name}`)
    },
    [applyEdit, previewNotes, selectedClipId, stopPlayback],
  )

  /* ---------- 片段架 ---------- */

  const sourceLabel = useCallback(
    (source: ProjectSource): string => {
      const index = projectRef.current?.sources.findIndex((item) => item.id === source.id) ?? -1
      return source.name?.trim() || `片段 ${index >= 0 ? index + 1 : 1}`
    },
    [],
  )

  /** 片段架里点卡片：只试听这一段，音色跟它在时间轴上的块走。 */
  const handlePreviewSource = useCallback(
    (source: ProjectSource) => {
      const file = projectRef.current
      if (file === null) return
      const found = findClipsBySource(file.tracks, source.id)[0]
      const instrumentId =
        found === undefined ? instrumentIdRef.current : clipInstrumentId(found.track, found.clip)
      const name = findInstrument(instrumentId)?.name ?? '音色'
      stopPlayback()
      const playback = previewNotes(source.notes, instrumentId, 0.55 * (found?.track.gain ?? 1))
      setMessage(
        isInstrumentLoaded(instrumentId)
          ? `${sourceLabel(source)} · ${name}`
          : `正在准备${name}……`,
      )
      void playback?.ready
        .then(() => setMessage(`${sourceLabel(source)} · ${name}`))
        .catch((error: unknown) => {
          setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
        })
    },
    [previewNotes, sourceLabel, stopPlayback],
  )

  const startRenameSource = useCallback(
    (source: ProjectSource) => {
      cancelRenameRef.current = false
      setRenamingSourceId(source.id)
      setSourceNameDraft(sourceLabel(source))
    },
    [sourceLabel],
  )

  const commitRenameSource = useCallback(
    (sourceId: string) => {
      if (cancelRenameRef.current) {
        cancelRenameRef.current = false
        setRenamingSourceId(null)
        return
      }
      const name = sourceNameDraft.trim()
      setRenamingSourceId(null)
      if (name === '') return
      applyEdit((current) => ({
        ...current,
        sources: current.sources.map((source) =>
          source.id === sourceId ? { ...source, name } : source,
        ),
      }))
    },
    [applyEdit, sourceNameDraft],
  )

  /**
   * 片段架上换音色：这段录音用到的所有积木一起换。
   *
   * 音色本身属于块（D-013），但片段架管的是「这一段录音」。
   * 在这里换，意思就是「我这一段想用古筝」，所以所有引用它的块都跟着换。
   */
  const handleSourceInstrumentChange = useCallback(
    (source: ProjectSource, id: string) => {
      const file = projectRef.current
      if (file === null) return
      const blocks = findClipsBySource(file.tracks, source.id)
      if (blocks.length === 0) {
        setMessage('这段录音还没放上轨道，先摆一块再换音色。')
        return
      }
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip) =>
            clip.sourceId === source.id ? { ...clip, instrumentId: id } : clip,
          ),
        })),
      }))

      const first = blocks[0]
      const name = findInstrument(id)?.name ?? '新音色'
      stopPlayback()
      const playback = previewNotes(source.notes, id, 0.55 * (first?.track.gain ?? 1))
      setMessage(`「${sourceLabel(source)}」换成${name}`)
      void playback?.ready
        .then(() => setMessage(`「${sourceLabel(source)}」换成${name}`))
        .catch((error: unknown) => {
          setMessage(`音色加载失败：${error instanceof Error ? error.message : String(error)}`)
        })
    },
    [applyEdit, previewNotes, sourceLabel, stopPlayback],
  )

  const handleRemoveSource = useCallback(
    (source: ProjectSource) => {
      const file = projectRef.current
      if (file === null) return
      const blocks = findClipsBySource(file.tracks, source.id)
      const label = sourceLabel(source)
      const detail =
        blocks.length > 0
          ? `用到它的 ${blocks.length} 块积木会一起消失。`
          : '这段录音会从片段架里消失。'
      if (!window.confirm(`删掉「${label}」？${detail}`)) return

      stopPlayback()
      setSelectedClipId(null)
      setLastTake((previous) => (previous?.sourceId === source.id ? null : previous))
      applyEdit((current) => ({
        ...current,
        sources: current.sources.filter((item) => item.id !== source.id),
        tracks: current.tracks
          .map((track) => ({
            ...track,
            clips: track.clips.filter((clip) => clip.sourceId !== source.id),
          }))
          .filter((track) => track.clips.length > 0),
      }))
      setUndoToast(`已删掉「${label}」`)
      setMessage('删掉了。原始录音和积木都能用「撤销」找回。')
    },
    [applyEdit, sourceLabel, stopPlayback],
  )

  const handleClear = useCallback(() => {
    if (!window.confirm('清空工程？所有录音都会从时间轴上消失，可以用撤销找回。')) return
    stopPlayback()
    pushUndo(projectRef.current)
    void clearProject().then(() => {
      setProject(emptyProject())
      setSelectedClipId(null)
      setLastTake(null)
      setUndoToast('工程已清空')
      setMessage('清空了，从头再来。想找回就点「撤销」。')
    })
  }, [pushUndo, stopPlayback])

  /**
   * 导出 MIDI：只写音符，不写声音。
   * 体积极小、能在任何音乐软件里继续编辑；代价是听不到这十二种音色，
   * 对方软件会用它自己的音源演奏。
   */
  const handleExportMidi = useCallback(() => {
    const file = projectRef.current
    if (file === null) return

    const scheduled = scheduleTimeline(file.tracks, sourceMap(file.sources))
    const byInstrument = new Map<string, RawNote[]>()
    for (const item of scheduled) {
      if (item.notes.length === 0) continue
      const list = byInstrument.get(item.instrumentId) ?? []
      list.push(...item.notes)
      byInstrument.set(item.instrumentId, list)
    }

    if (byInstrument.size === 0) {
      setMessage('时间轴上还没有内容，先哼一段。')
      return
    }

    const parts = [...byInstrument.entries()].map(([id, notes]) => {
      const def = findInstrument(id)
      return { name: def?.name ?? id, program: def?.gmProgram ?? 0, notes }
    })
    const noteCount = parts.reduce((sum, part) => sum + part.notes.length, 0)

    const bytes = encodeMidi(parts, { title: '亨伯' })
    downloadBlob(new Blob([bytes], { type: 'audio/midi' }), `humblox-${todayStamp()}.mid`)
    setExportOpen(false)
    setMessage(`MIDI 导出好了：${parts.length} 种乐器、${noteCount} 个音`)
  }, [])

  /**
   * 导出 WAV：把多轨真正渲染成声音。
   * 要重新跑一遍所有音色，比 MIDI 慢，但得到的是「你听到的那个版本」。
   */
  const handleExportWav = useCallback(async () => {
    const file = projectRef.current
    if (file === null) return

    setExporting(true)
    setMessage('正在准备音色……')
    try {
      const result = await renderTimeline(file.tracks, sourceMap(file.sources), {
        onProgress: (ratio) => setMessage(`正在准备音色 ${Math.round(ratio * 100)}%`),
      })
      if (result.samples.length === 0) {
        setMessage('没有可导出的内容。')
        return
      }
      setMessage('正在写入文件……')
      const wav = renderToWav(result)
      downloadBlob(new Blob([wav], { type: 'audio/wav' }), `humblox-${todayStamp()}.wav`)
      setExportOpen(false)
      setMessage(
        `WAV 导出好了：${result.durationSec.toFixed(1)} 秒、44.1 kHz、${result.instrumentIds.length} 种乐器`,
      )
    } catch (error) {
      setMessage(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setExporting(false)
    }
  }, [])

  /**
   * 导出工程：把工程结构和原始录音一起打包成一个 JSON。
   * 换电脑、换浏览器都能接着做；P5 的原始录音就在文件里。
   */
  const handleExportProject = useCallback(async () => {
    const file = projectRef.current
    if (file === null) return

    setExporting(true)
    setMessage('正在打包工程……')
    try {
      const text = await serializeProject(file)
      downloadBlob(
        new Blob([text], { type: 'application/json' }),
        `humblox-${todayStamp()}.humblox.json`,
      )
      setExportOpen(false)
      setMessage(
        `工程导出好了：${file.tracks.length} 条轨、${countClips(file)} 块积木，录音都在文件里`,
      )
    } catch (error) {
      setMessage(`工程导出失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setExporting(false)
    }
  }, [])

  /** 导入工程：先解析校验，确认覆盖后再写库；覆盖前的那一份留在撤销栈里。 */
  const handleImportProject = useCallback(
    async (file: File) => {
      try {
        const imported = await parseProjectText(await file.text())
        const current = projectRef.current
        if (current !== null && (current.sources.length > 0 || current.tracks.length > 0)) {
          if (!window.confirm('导入会替换当前工程，确定吗？导入后可以用撤销找回。')) return
        }

        stopPlayback()
        pushUndo(current)
        await saveProject(imported)
        setProject(imported)
        setSelectedClipId(null)
        setLastTake(null)
        setShelfOpen(false)
        setMoreOpen(false)
        setUndoToast('工程已导入')
        setMessage(
          `工程导入好了：${imported.tracks.length} 条轨、${countClips(imported)} 块积木`,
        )
      } catch (error) {
        setMessage(
          `工程导入失败：${error instanceof Error ? error.message : String(error)}`,
        )
      } finally {
        if (importInputRef.current !== null) importInputRef.current.value = ''
      }
    },
    [pushUndo, stopPlayback],
  )

  /** 拖灵敏度滑杆：只影响下一次录音。已录好的片段不跟着变——
   *  工作台里每块积木是独立成品，改全局阈值会把它们一起搅乱。 */
  const handleSensitivityChange = useCallback((value: number) => {
    setSensitivity(value)
    sensitivityRef.current = value
  }, [])

  /**
   * 拖「整齐 / 自然」滑杆：把工程里所有录音从原始音符重算一遍。
   * 0 = 自然（节奏和哼的一样），1 = 整齐（起止点全落到最近的网格线上）。
   */
  const handleGrooveChange = useCallback(
    (value: number) => {
      const clamped = Math.min(Math.max(value, GROOVE_MIN), GROOVE_MAX)
      const file = projectRef.current
      const songKey = effectiveSongKey(file)
      if (file === null || songKey === null) return
      applyEdit((current) => refitSources(current, effectiveSongKey(current) ?? songKey, clamped))
      setMessage(
        clamped === 0 ? '节奏：自然，和你哼的一样。' : `节奏：对齐了 ${Math.round(clamped * 100)}%。`,
      )
    },
    [applyEdit],
  )

  /**
   * 「感觉：明亮 / 忧郁」二选一：主音不变，只换调式，工程里所有录音重新贴调。
   * 界面不出现大调、小调这类词（P3）。
   */
  const handleModeChange = useCallback(
    (mode: 'major' | 'minor') => {
      const file = projectRef.current
      const key = effectiveSongKey(file)
      if (file === null || key === null) {
        setMessage('先哼一段，再说感觉。')
        return
      }
      if (key.mode === mode) return
      const songKey: MusicalKey = { tonic: key.tonic, mode }
      applyEdit((current) => refitSources(current, songKey, current.groove ?? DEFAULT_GROOVE))
      setMessage(mode === 'major' ? '换成更明亮的弹法，听听看。' : '换成更忧郁的弹法，听听看。')
    },
    [applyEdit],
  )

  const tracks = project?.tracks ?? []
  const durationSec = timelineDurationSec(tracks)
  const sources = project !== null ? sourceMap(project.sources) : new Map<string, ProjectSource>()
  const contentWidth = Math.max(durationSec, 20) * PX_PER_SEC
  const grooveValue = project?.groove ?? DEFAULT_GROOVE
  const songKeyNow = effectiveSongKey(project)
  const inShell = isEmbeddedWebView()
  const clipCount = countClips(project)
  const selectedClipInfo =
    selectedClipId === null
      ? null
      : (() => {
          for (const track of tracks) {
            const clip = track.clips.find((item) => item.id === selectedClipId)
            if (clip !== undefined) return { track, clip }
          }
          return null
        })()
  /** 音色面板显示谁：选中块就看块，没选块就看下次录音 */
  const paletteInstrumentId =
    selectedClipInfo === null
      ? instrumentId
      : clipInstrumentId(selectedClipInfo.track, selectedClipInfo.clip)

  return (
    <div className="studio" data-testid="studio">
      <header className="studio-top">
        <div className="studio-brand">
          <h1>亨伯</h1>
          <span className="studio-sub">哼一段，变成乐器</span>
        </div>
        <div className="studio-status">
          <span className="mono" data-testid="studio-duration">
            {formatTime(durationSec)}
          </span>
          <span className="studio-count" data-testid="studio-clip-count">
            {clipCount} 块积木
          </span>
          {clipCount > 0 && (
            <div className="export-wrap">
              <button
                className="studio-text-button"
                onClick={() => {
                  setExportOpen((open) => !open)
                  setMoreOpen(false)
                }}
                data-testid="export-toggle"
                aria-expanded={exportOpen}
              >
                导出 {exportOpen ? '▴' : '▾'}
              </button>
              {exportOpen && (
                <div className="export-menu" data-testid="export-menu">
                  <button
                    className="export-item"
                    onClick={() => void handleExportWav()}
                    disabled={exporting}
                    data-testid="export-wav"
                  >
                    <span className="export-name">WAV</span>
                    <span className="export-desc">音频文件，能直接听、能发给别人</span>
                  </button>
                  <button
                    className="export-item"
                    onClick={handleExportMidi}
                    disabled={exporting}
                    data-testid="export-midi"
                  >
                    <span className="export-name">MIDI</span>
                    <span className="export-desc">音符文件，能在别的音乐软件里继续改</span>
                  </button>
                  <button
                    className="export-item"
                    onClick={() => void handleExportProject()}
                    disabled={exporting}
                    data-testid="export-project"
                  >
                    <span className="export-name">工程</span>
                    <span className="export-desc">工程文件，换台电脑也能接着做</span>
                  </button>
                  {exporting && <span className="export-busy">正在打包，别关页面……</span>}
                </div>
              )}
            </div>
          )}

          {/* 少用和危险的操作收进「更多」：清空不再占一个常驻按钮（D-010） */}
          <div className="export-wrap">
            <button
              className="studio-text-button"
              onClick={() => {
                setMoreOpen((open) => !open)
                setExportOpen(false)
              }}
              data-testid="more-toggle"
              aria-expanded={moreOpen}
            >
              更多 {moreOpen ? '▴' : '▾'}
            </button>
            {moreOpen && (
              <div className="export-menu" data-testid="more-menu">
                <button
                  className="export-item"
                  onClick={() => {
                    setShelfOpen(true)
                    setMoreOpen(false)
                  }}
                  data-testid="more-shelf"
                >
                  <span className="export-name">片段架</span>
                  <span className="export-desc">所有录过的片段，试听、换音色、改名、删除</span>
                </button>
                <button
                  className="export-item"
                  onClick={() => {
                    setMoreOpen(false)
                    importInputRef.current?.click()
                  }}
                  data-testid="more-import"
                >
                  <span className="export-name">导入工程</span>
                  <span className="export-desc">打开之前导出的 .humblox.json 文件</span>
                </button>
                <button
                  className="export-item"
                  onClick={() => {
                    setMoreOpen(false)
                    handleUndo()
                  }}
                  disabled={undoCount === 0}
                  data-testid="more-undo"
                >
                  <span className="export-name">撤销</span>
                  <span className="export-desc">回到上一步（Ctrl+Z）</span>
                </button>
                {clipCount > 0 && (
                  <button
                    className="export-item danger"
                    onClick={() => {
                      setMoreOpen(false)
                      handleClear()
                    }}
                    data-testid="studio-clear"
                  >
                    <span className="export-name">清空工程</span>
                    <span className="export-desc">所有录音都会离开时间轴，可以用撤销找回</span>
                  </button>
                )}
              </div>
            )}
          </div>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="import-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file !== undefined) void handleImportProject(file)
            }}
          />
        </div>
      </header>

      <main className="studio-stage">
        {tracks.length === 0 ? (
          <div className="studio-empty" data-testid="studio-empty">
            <p>还没有声音。</p>
            <p
              className="dim"
              data-testid="studio-empty-hint"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {engineFailed
                ? '转谱引擎暂时不可用，请检查网络后重试。'
                : engineReady
                  ? '点下面的圆按钮，哼一段试试。'
                  : '正在准备转谱引擎……'}
            </p>
          </div>
        ) : (
          <div className="tl-scroll">
            <div className="tl-inner" style={{ width: `${TRACK_HEAD_WIDTH + contentWidth}px` }}>
              <div className="tl-ruler-row">
                <div className="tl-corner" style={{ width: TRACK_HEAD_WIDTH }}>
                  轨道
                </div>
                <TimelineRuler durationSec={durationSec} pxPerSec={PX_PER_SEC} width={contentWidth} />
              </div>

              {tracks.map((track, index) => (
                <TrackLane
                  key={track.id}
                  track={track}
                  sources={sources}
                  pxPerSec={PX_PER_SEC}
                  laneWidth={contentWidth}
                  index={index}
                  selectedClipId={selectedClipId}
                  onSelectClip={setSelectedClipId}
                  onMoveClip={(clipId, startSec) => handleMoveClip(track.id, clipId, startSec)}
                  onResizeClip={(clipId, durationSec) => handleResizeClip(track.id, clipId, durationSec)}
                  onToggleMute={(muted) => handleToggleMute(track.id, muted)}
                  onRemoveTrack={() => handleRemoveTrack(track)}
                />
              ))}

              {tracks.length < 3 && (
                <div
                  className="tl-hint-row"
                  style={{
                    width: `${TRACK_HEAD_WIDTH + contentWidth}px`,
                    paddingLeft: `${TRACK_HEAD_WIDTH + 16}px`,
                  }}
                >
                  <span>再哼一段就会多一条轨。拖一拖积木，让它们对齐或叠在一起。</span>
                </div>
              )}

              <div
                ref={playheadRef}
                className="tl-playhead"
                style={{ left: `${TRACK_HEAD_WIDTH}px`, height: `${TRACK_HEIGHT * tracks.length}px` }}
                data-testid="timeline-playhead"
              />
            </div>
          </div>
        )}
      </main>

      <footer className="studio-dock">
        {/* 片段架：录过的每一段都在这儿，是录音池的视图，不是另一条时间轴 */}
        {shelfOpen && project !== null && (
          <div className="studio-shelf" data-testid="studio-shelf">
            <div className="studio-shelf-head">
              <span>片段架 · {project.sources.length} 段</span>
              <span className="studio-shelf-hint">
                换音色会改掉用到这段录音的所有积木
              </span>
              <button
                className="studio-text-button"
                onClick={() => setShelfOpen(false)}
                data-testid="shelf-close"
              >
                收起
              </button>
            </div>
            {project.sources.length === 0 ? (
              <p className="studio-shelf-empty">还没有录过片段。哼一段，它就会出现在这里。</p>
            ) : (
              <div className="studio-shelf-list">
                {project.sources.map((source, index) => {
                  const blocks = findClipsBySource(tracks, source.id)
                  const instruments = new Set(
                    blocks.map((block) => clipInstrumentId(block.track, block.clip)),
                  )
                  const instrumentText =
                    instruments.size > 1
                      ? '多种音色'
                      : (findInstrument([...instruments][0] ?? instrumentId)?.name ?? '钢琴')
                  const selectedInstrument =
                    blocks[0] === undefined
                      ? instrumentId
                      : clipInstrumentId(blocks[0].track, blocks[0].clip)
                  const label = source.name?.trim() || `片段 ${index + 1}`
                  const waveform = shelfWaveforms[source.id]

                  return (
                    <article
                      className="shelf-card"
                      key={source.id}
                      data-testid="shelf-card"
                      data-source-id={source.id}
                    >
                      <button
                        className="shelf-wave"
                        onClick={() => handlePreviewSource(source)}
                        data-testid="shelf-preview"
                        aria-label={`试听${label}`}
                        title="试听这一段"
                      >
                        {waveform === undefined ? (
                          <span className="shelf-wave-empty">波形准备中……</span>
                        ) : (
                          <WaveformNotes waveform={waveform} notes={source.notes} />
                        )}
                      </button>
                      <div className="shelf-meta">
                        {renamingSourceId === source.id ? (
                          <input
                            className="shelf-name-input"
                            value={sourceNameDraft}
                            autoFocus
                            onChange={(event) => setSourceNameDraft(event.target.value)}
                            onBlur={() => commitRenameSource(source.id)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') event.currentTarget.blur()
                              if (event.key === 'Escape') {
                                cancelRenameRef.current = true
                                event.currentTarget.blur()
                              }
                            }}
                            data-testid="shelf-name-input"
                            aria-label="片段名字"
                          />
                        ) : (
                          <span className="shelf-name" data-testid="shelf-name">
                            {label}
                          </span>
                        )}
                        <span className="shelf-sub">
                          {source.durationSec.toFixed(1)} 秒 · {instrumentText}
                        </span>
                      </div>
                      <div className="shelf-actions">
                        <select
                          value={selectedInstrument}
                          onChange={(event) =>
                            handleSourceInstrumentChange(source, event.target.value)
                          }
                          data-testid="shelf-instrument"
                          aria-label={`${label}的音色`}
                        >
                          {INSTRUMENTS.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} · {item.mood}
                            </option>
                          ))}
                        </select>
                        <button
                          className="studio-text-button"
                          onClick={() => startRenameSource(source)}
                          data-testid="shelf-rename"
                        >
                          改名
                        </button>
                        <button
                          className="studio-text-button danger"
                          onClick={() => handleRemoveSource(source)}
                          data-testid="shelf-remove"
                        >
                          删除
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        )}

        <div className="studio-dock-row">
          <div className="studio-inst-toggle">
            <button
              className="studio-chip"
              onClick={() => setPaletteOpen((open) => !open)}
              data-testid="instrument-toggle"
              aria-expanded={paletteOpen}
            >
              音色 · {findInstrument(paletteInstrumentId)?.name ?? '钢琴'}
              <span className="chip-caret">{paletteOpen ? '▾' : '▸'}</span>
            </button>
            <span className="studio-hint-inline">
              {selectedClipInfo !== null
                ? `改「${selectedClipInfo.track.name}」的这块`
                : '下次录音用'}
            </span>
          </div>

          <div className="studio-transport">
            <button
              className="studio-play"
              onClick={playing ? stopPlayback : playAll}
              disabled={tracks.length === 0}
              data-testid="studio-play"
            >
              {playing ? '停' : '▶ 播放'}
            </button>
            <button
              className={`sing-button small${stage === 'recording' ? ' recording' : ''}`}
              onClick={handleMainButton}
              disabled={stage === 'requesting' || stage === 'working' || engineFailed}
              data-testid="studio-record"
              aria-label={
                stage === 'recording'
                  ? '停止哼唱'
                  : stage === 'requesting'
                    ? '正在连接麦克风'
                    : engineFailed
                      ? '转谱引擎不可用'
                      : '开始哼唱'
              }
            >
              <span className="sing-button-ring" />
              {stage === 'recording' ? (
                <span className="sing-button-sec small">{recordSec.toFixed(1)}</span>
              ) : (
                <span className="sing-button-label">
                  {stage === 'requesting' ? '连接中' : engineFailed ? '暂不可用' : '哼一段'}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* 选中一块后，操作放在控制台里，不压在积木上——短块的中间要留给拖动 */}
        {selectedClipInfo !== null && (
          <div className="studio-clip-actions" data-testid="studio-clip-actions">
            <span className="studio-clip-actions-label">
              「{selectedClipInfo.track.name}」的这块
            </span>
            <button
              onClick={() => handlePreviewClip(selectedClipInfo.clip.id)}
              data-testid="clip-preview"
            >
              试听
            </button>
            <button
              onClick={() =>
                handleDuplicateClip(selectedClipInfo.track.id, selectedClipInfo.clip.id)
              }
              data-testid="clip-duplicate"
            >
              复制
            </button>
            <button
              className="danger"
              onClick={() => handleRemoveClip(selectedClipInfo.track.id, selectedClipInfo.clip.id)}
              data-testid="clip-remove"
            >
              删除
            </button>
          </div>
        )}

        {/* 录音就发生在控制台里：频谱直接跟在按钮下面，录完的波形也留在这里 */}
        {stage === 'recording' && (
          <div className="studio-live" data-testid="studio-live">
            <div className="studio-live-head">
              <span className="mono">{recordSec.toFixed(1)}s</span>
              <span>
                {micMuted
                  ? '已静音，这段不会录进去'
                  : peakLevel > 0.002
                    ? '正在录，哼完再点一次'
                    : '太安静了，靠近麦克风'}
              </span>
              <button
                className={`studio-mute${micMuted ? ' muted' : ''}`}
                onClick={toggleMicMute}
                data-testid="studio-mute"
              >
                {micMuted ? '恢复录音' : '静音'}
              </button>
            </div>
            <SpectrumMeter monitor={monitor} active={stage === 'recording'} />
          </div>
        )}

        {(stage === 'requesting' || stage === 'working') && (
          <div className="studio-working" data-testid="studio-working" aria-hidden="true">
            <span className="sing-spinner" />
            <span>{message}</span>
          </div>
        )}

        {stage === 'idle' && lastTake !== null && (
          <div className="studio-take" data-testid="studio-take">
            <div className="studio-live-head">
              <span>
                刚刚录的 · {lastTake.durationSec.toFixed(1)} 秒 · {lastTake.notes.length} 个音
              </span>
              <span className="studio-take-actions">
                <button
                  className="studio-text-button"
                  onClick={handlePreviewTake}
                  disabled={lastTake.notes.length === 0}
                  data-testid="take-preview"
                >
                  单独听
                </button>
                <button
                  className="studio-text-button"
                  onClick={() => {
                    stopPreview()
                    setLastTake(null)
                  }}
                  data-testid="take-dismiss"
                >
                  收起
                </button>
              </span>
            </div>
            <WaveformNotes waveform={lastTake.waveform} notes={lastTake.notes} />
          </div>
        )}

        {paletteOpen && (
          <div className="instrument-row studio-palette" data-testid="instrument-palette">
            {INSTRUMENTS.map((item) => (
              <button
                key={item.id}
                className={`instrument-card${item.id === paletteInstrumentId ? ' active' : ''}`}
                onClick={() => handleInstrumentChange(item.id)}
                data-testid={`instrument-${item.id}`}
                aria-pressed={item.id === paletteInstrumentId}
              >
                <span className="instrument-name">{item.name}</span>
                <span className="instrument-mood">{item.mood}</span>
              </button>
            ))}
          </div>
        )}

        <div className="studio-dock-row bottom">
          <label className="studio-tune-inline">
            <span>灵敏度</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={sensitivity}
              onChange={(event) => handleSensitivityChange(Number(event.target.value))}
              data-testid="studio-sensitivity"
              aria-label="灵敏度"
            />
            <span className="mono">{sensitivity.toFixed(2)}</span>
          </label>
          <label className="studio-mic">
            <span>麦克风</span>
            <select
              value={deviceId}
              onChange={(event) => {
                setDeviceId(event.target.value)
                deviceIdRef.current = event.target.value
              }}
              disabled={stage === 'recording'}
              data-testid="studio-mic-device"
              aria-label="麦克风设备"
              title="机器上有多个输入时，选错的那个表现就是「怎么哼都没反应」"
            >
              <option value="">系统默认</option>
              {micDevices.map((device, index) => (
                <option
                  key={device.deviceId === '' ? `slot-${index}` : device.deviceId}
                  value={device.deviceId}
                >
                  {device.label}
                </option>
              ))}
            </select>
          </label>
          {clipCount > 0 && songKeyNow !== null && (
            <>
              <label className="studio-mic">
                <span>感觉</span>
                <select
                  value={songKeyNow.mode}
                  onChange={(event) => handleModeChange(event.target.value as 'major' | 'minor')}
                  data-testid="studio-mode"
                  aria-label="明亮或忧郁"
                  title="自动认出来的感觉，也可以点开换个弹法听听"
                >
                  <option value="major">明亮</option>
                  <option value="minor">忧郁</option>
                </select>
              </label>
              <label className="studio-tune-inline">
                <span>整齐</span>
                <input
                  type="range"
                  min={GROOVE_MIN}
                  max={GROOVE_MAX}
                  step="0.05"
                  value={grooveValue}
                  onChange={(event) => handleGrooveChange(Number(event.target.value))}
                  data-testid="studio-groove"
                  aria-label="整齐与自然"
                />
                <span className="mono">{Math.round(grooveValue * 100)}%</span>
              </label>
            </>
          )}

          <p
            className="studio-message"
            data-testid="studio-message"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {message}
          </p>
          {engineFailed && (
            <button
              className="studio-text-button"
              onClick={prepareEngine}
              data-testid="engine-retry"
            >
              重试准备转谱引擎
            </button>
          )}
          {transcribeRetryAvailable && failedAudioRef.current !== null && (
            <button
              className="studio-text-button"
              onClick={() => {
                const failedAudio = failedAudioRef.current
                if (failedAudio !== null) void runTranscribe(failedAudio)
              }}
              data-testid="transcribe-retry"
            >
              重试识别
            </button>
          )}
          {/*
            这里原来挂着「极简模式 / 高级信息」两个链接，等于在界面上摆了一道
            「我该用哪个」的选择题。产品只有一个界面，其他页面是排查用的，
            用地址直接进，不在界面上露脸。
          */}
        </div>

        {undoToast !== null && (
          <p className="studio-undo" data-testid="studio-undo-toast">
            <span>{undoToast}</span>
            <button
              className="studio-undo-button"
              onClick={handleUndo}
              data-testid="studio-undo"
            >
              撤销
            </button>
          </p>
        )}

        {silentWarning && (
          <p className="sing-warn">刚才麦克风几乎没收到声音，检查一下输入设备。</p>
        )}
        {noiseWarning && (
          <p className="sing-warn" data-testid="studio-noise-warning">
            刚才环境有点吵，底噪快盖过你的哼唱了。已经自动滤掉一部分，想更准就靠近麦克风一点，
            或者换个安静的地方再哼一次。
          </p>
        )}
        {/*
          深度清洗只在刚录完这一段之后出现：它是针对「这一段太吵」的补救，
          不是常驻功能。要下载 158MB、跑几十秒，藏进菜单里比摆在脸上更糟。
        */}
        {lastTake !== null && lastTake.sourceId !== '' && (
          <p className="sing-warn" data-testid="studio-deep-clean">
            {cleanJob !== null ? (
              <>
                {cleanJob.phase === 'download' ? '正在下载人声模型' : '正在分离人声'}{' '}
                {Math.round(cleanJob.ratio * 100)}%
                {cleanJob.detail === '' ? '' : `（${cleanJob.detail}）`}
                <button
                  type="button"
                  className="sing-deep-clean-btn"
                  onClick={() => cleanCancelRef.current?.()}
                >
                  取消
                </button>
              </>
            ) : isSeparationSupported() ? (
              <>
                <button
                  type="button"
                  className="sing-deep-clean-btn"
                  data-testid="studio-deep-clean-run"
                  onClick={() => void deepCleanLastTake()}
                >
                  深度清洗这一段
                </button>{' '}
                会把哼唱从噪声里单独捞出来重新听一遍。慢，第一次还要下载 158MB 的人声模型；
                吵得厉害时能多认出一半的音。
              </>
            ) : (
              <span data-testid="studio-deep-clean-unsupported">
                这台浏览器没有 WebGPU，深度清洗跑不起来。换新版 Chrome 或 Edge 可以。
              </span>
            )}
          </p>
        )}
        {inShell && (
          <p className="sing-warn">
            这个页面跑在应用内预览面板里，麦克风可能不弹权限框。把地址复制到系统浏览器打开。
          </p>
        )}
      </footer>
    </div>
  )
}

/** 在工程里按录音 id 找它被摆在哪一块上。 */
function findClipBySource(
  tracks: readonly Track[],
  sourceId: string,
): { track: Track; clip: TrackClip } | null {
  for (const track of tracks) {
    const clip = track.clips.find((item) => item.sourceId === sourceId)
    if (clip !== undefined) return { track, clip }
  }
  return null
}

/** 一段录音可能被摆成好几块积木，片段架换音色/删除时要一起处理。 */
function findClipsBySource(
  tracks: readonly Track[],
  sourceId: string,
): Array<{ track: Track; clip: TrackClip }> {
  const found: Array<{ track: Track; clip: TrackClip }> = []
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (clip.sourceId === sourceId) found.push({ track, clip })
    }
  }
  return found
}

/** 在工程里按 id 找一块积木，连同它所在的轨道。 */
function findClip(
  tracks: readonly Track[],
  clipId: string,
): { track: Track; clip: TrackClip } | null {
  for (const track of tracks) {
    const clip = track.clips.find((item) => item.id === clipId)
    if (clip !== undefined) return { track, clip }
  }
  return null
}

/** 时长显示成 0:12.4，比纯秒数好读。 */
function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00.0'
  const minutes = Math.floor(sec / 60)
  const rest = sec - minutes * 60
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`
}
