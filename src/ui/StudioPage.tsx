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
  clampStartSec,
  scheduleTimeline,
  snapSec,
  timelineDurationSec,
  type Track,
  type TrackClip,
} from '@core/timeline'
import { createAudioMonitor, type AudioMonitor } from '@audio/audioMonitor'
import { createPitchTrack, type PitchTrack } from '@audio/pitchTrack'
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
} from '@audio/instruments'
import { playTimeline, type TimelinePlayback } from '@audio/timelinePlayback'
import { encodeMidi } from '@core/midi'
import { DEFAULT_SENSITIVITY } from '@core/sensitivity'
import { renderTimeline, renderToWav } from '@audio/render'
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
  type ProjectFileV2,
  type ProjectSource,
} from '@storage/projectStore'
import { PitchTimeline } from './PitchTimeline'
import { SpectrumMeter } from './SpectrumMeter'
import { TRACK_HEAD_WIDTH, TRACK_HEIGHT, TimelineRuler, TrackLane } from './TrackLane'

type Stage = 'idle' | 'recording' | 'working'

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
/** 每秒多少像素。放大一点才看得清音符，太密了就横向滚 */
const PX_PER_SEC = 46

export function StudioPage(): React.JSX.Element {
  const [project, setProject] = useState<ProjectFileV2 | null>(null)
  const [stage, setStage] = useState<Stage>('idle')
  const [message, setMessage] = useState('')
  const [recordSec, setRecordSec] = useState(0)
  const [peakLevel, setPeakLevel] = useState(0)
  const [pitchTrack, setPitchTrack] = useState<PitchTrack | null>(null)
  const [playing, setPlaying] = useState(false)
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null)
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [instrumentId, setInstrumentId] = useState(DEFAULT_INSTRUMENT_ID)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sensitivity, setSensitivity] = useState(DEFAULT_SENSITIVITY)
  const [silentWarning, setSilentWarning] = useState(false)
  const [engineReady, setEngineReady] = useState(false)
  /** 录音中的实时监控器，频谱靠它画。放 state 是因为 canvas 每帧读它 */
  const [monitor, setMonitor] = useState<AudioMonitor | null>(null)
  /** 录音期间是否把麦克风静音。静音不是暂停：录音器照跑，录进去的是静音段 */
  const [micMuted, setMicMuted] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  /** 可用的麦克风列表。没授权时浏览器会隐藏设备名，只能显示序号 */
  const [micDevices, setMicDevices] = useState<Array<{ deviceId: string; label: string }>>([])
  const [deviceId, setDeviceId] = useState('')

  const recorderRef = useRef<MediaRecorder | null>(null)
  /** 录音中的音轨。静音开关直接切 track.enabled，MediaRecorder 照录（录到的是静音） */
  const activeStreamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const monitorRef = useRef<AudioMonitor | null>(null)
  const pitchTrackRef = useRef<PitchTrack | null>(null)
  const tickerRef = useRef<number | null>(null)
  const autoStopRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)
  /** 整段录音的峰值保持。时实读 audioMonitor.peak() 拿到的是瞬时值，
   *  刚好落在过零点就会被判成「没收到声音」，误报就是这么来的。 */
  const peakHoldRef = useRef(0)
  const playbackRef = useRef<TimelinePlayback | null>(null)
  const rafRef = useRef<number | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const pxPerSecRef = useRef(PX_PER_SEC)
  const instrumentIdRef = useRef(DEFAULT_INSTRUMENT_ID)
  const sensitivityRef = useRef(DEFAULT_SENSITIVITY)
  const projectRef = useRef<ProjectFileV2 | null>(null)
  /** 录音是在回调里触发的，读 state 会拿到旧值 */
  const deviceIdRef = useRef('')

  projectRef.current = project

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
    void warmup().then(
      () => setEngineReady(true),
      () => setEngineReady(true),
    )
  }, [])

  useEffect(() => {
    let active = true
    void loadProject().then((file) => {
      if (!active) return
      setProject(file)
      const lastTrack = file?.tracks[file.tracks.length - 1]
      if (lastTrack !== undefined) {
        setSelectedTrackId(lastTrack.id)
        setInstrumentId(lastTrack.instrumentId)
        instrumentIdRef.current = lastTrack.instrumentId
      }
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    return () => {
      stopTicker()
      stopMonitor()
      playbackRef.current?.stop()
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

  const stopPlayback = useCallback(() => {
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
  }, [])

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
    setMessage('正在听懂你哼的旋律……')
    try {
      const data = await blob.arrayBuffer()
      const decodeCtx = new AudioContext()
      let decoded: AudioBuffer
      try {
        decoded = await decodeCtx.decodeAudioData(data)
      } finally {
        void decodeCtx.close()
      }

      const result = await transcribeAudioBuffer(decoded, undefined, {
        sensitivity: sensitivityRef.current,
      })

      if (result.notes.length === 0) {
        setStage('idle')
        setMessage('没听出旋律。把灵敏度往右拉一点，或者再哼一次。')
        return
      }

      const source: ProjectSource = {
        id: crypto.randomUUID(),
        createdAt: Date.now(),
        durationSec: decoded.duration,
        audio: blob,
        audioType: blob.type,
        notes: result.notes,
        sensitivity: sensitivityRef.current,
        transcribe: {
          rawCount: result.rawCount,
          inferenceMs: result.inferenceMs,
          backend: result.engine.backend,
        },
      }

      const next = await appendSource(source, { instrumentId: instrumentIdRef.current })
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
      if (added !== undefined) setSelectedTrackId(added.id)
      setStage('idle')
      setMessage(`${result.notes.length} 个音，已摆到「${added?.name ?? '新轨道'}」上`)

      // 录完立刻播整首——这是「哼、听、拼」里「听」的那一步
      const playback = playTimeline(next.tracks, sourceMap(next.sources))
      playbackRef.current?.stop()
      playbackRef.current = playback
      setPlaying(true)
      startPlayheadLoop()
      void playback.ready.catch(() => {
        setPlaying(false)
      })
    } catch (error) {
      setStage('idle')
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [startPlayheadLoop])

  const startRecording = useCallback(async () => {
    setSilentWarning(false)
    setMessage('')
    stopPlayback()
    try {
      const stream = await openMicrophone(deviceIdRef.current === '' ? undefined : deviceIdRef.current)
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

      const track = createPitchTrack()
      pitchTrackRef.current = track
      setPitchTrack(track)

      peakHoldRef.current = 0
      tickerRef.current = window.setInterval(() => {
        const sec = (performance.now() - startedAtRef.current) / 1000
        setRecordSec(sec)
        const peak = audioMonitor.peak()
        if (peak > peakHoldRef.current) peakHoldRef.current = peak
        setPeakLevel(peakHoldRef.current)
        const pitch = audioMonitor.pitch()
        track.push(sec, pitch === null ? null : pitch.hz)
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
    if (stage === 'working') return
    void startRecording()
  }, [stage, startRecording])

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
   * 副作用放在 state 更新器里不算优雅，但必须拿到「编辑后的值」；
   * saveProject 幂等，StrictMode 双调用写两次同一份数据，无害。
   */
  const applyEdit = useCallback(
    (editor: (current: ProjectFileV2) => ProjectFileV2): void => {
      setProject((current) => {
        if (current === null) return current
        const next = editor(current)
        void saveProject(next)
        return next
      })
    },
    [],
  )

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
      const finalDuration = Math.max(snapSec(durationSec), 0.5)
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

  const handleRemoveClip = useCallback(
    (trackId: string, clipId: string) => {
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
    },
    [applyEdit],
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
      setSelectedTrackId(null)
      setSelectedClipId(null)
      applyEdit((current) => ({
        ...current,
        tracks: current.tracks.filter((item) => item.id !== track.id),
      }))
    },
    [applyEdit],
  )

  const handleInstrumentChange = useCallback(
    (id: string) => {
      setInstrumentId(id)
      instrumentIdRef.current = id
      const name = findInstrument(id)?.name ?? '新音色'
      const trackId = selectedTrackId
      if (trackId === null) {
        setMessage(`下次哼就用${name}`)
        return
      }

      // 换音色会立刻重播整首，所以这里要用「改完」的完整文件，而不是等渲染
      const current = projectRef.current
      if (current === null) return
      const next: ProjectFileV2 = {
        ...current,
        tracks: current.tracks.map((track) =>
          track.id === trackId ? { ...track, instrumentId: id } : track,
        ),
      }
      applyEdit(() => next)

      stopPlayback()
      const playback = playTimeline(next.tracks, sourceMap(next.sources))
      if (playback.durationSec <= 0) {
        setMessage(name)
        return
      }
      playbackRef.current = playback
      setPlaying(true)
      startPlayheadLoop()
      setMessage(isInstrumentLoaded(id) ? `${name}，听听看` : `正在准备${name}……`)
      void playback.ready.then(() => setMessage(`${name}，听听看`))
    },
    [applyEdit, selectedTrackId, startPlayheadLoop, stopPlayback],
  )

  const handleClear = useCallback(() => {
    if (!window.confirm('清空工程？所有录音都会消失，找不回来。')) return
    stopPlayback()
    void clearProject().then(() => {
      setProject(emptyProject())
      setSelectedTrackId(null)
      setSelectedClipId(null)
      setMessage('清空了，从头再来。')
    })
  }, [stopPlayback])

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

  /** 拖灵敏度滑杆：只影响下一次录音。已录好的片段不跟着变——
   *  工作台里每块积木是独立成品，改全局阈值会把它们一起搅乱。 */
  const handleSensitivityChange = useCallback((value: number) => {
    setSensitivity(value)
    sensitivityRef.current = value
  }, [])

  const tracks = project?.tracks ?? []
  const durationSec = timelineDurationSec(tracks)
  const sources = project !== null ? sourceMap(project.sources) : new Map<string, ProjectSource>()
  const contentWidth = Math.max(durationSec, 20) * PX_PER_SEC
  const inShell = isEmbeddedWebView()
  const clipCount = countClips(project)
  const selectedTrack = tracks.find((track) => track.id === selectedTrackId)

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
                onClick={() => setExportOpen((open) => !open)}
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
                  {exporting && <span className="export-busy">正在渲染，别关页面……</span>}
                </div>
              )}
            </div>
          )}
          {clipCount > 0 && (
            <button className="studio-text-button" onClick={handleClear} data-testid="studio-clear">
              清空
            </button>
          )}
        </div>
      </header>

      <main className="studio-stage">
        {tracks.length === 0 ? (
          <div className="studio-empty" data-testid="studio-empty">
            <p>还没有声音。</p>
            <p className="dim">
              {engineReady ? '点下面的圆按钮，哼一段试试。' : '正在准备转谱引擎……'}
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
                  onSelectTrack={(id) => {
                    setSelectedTrackId(id)
                    const found = tracks.find((item) => item.id === id)
                    if (found !== undefined) {
                      setInstrumentId(found.instrumentId)
                      instrumentIdRef.current = found.instrumentId
                    }
                  }}
                  onMoveClip={(clipId, startSec) => handleMoveClip(track.id, clipId, startSec)}
                  onResizeClip={(clipId, durationSec) => handleResizeClip(track.id, clipId, durationSec)}
                  onDuplicateClip={(clipId) => handleDuplicateClip(track.id, clipId)}
                  onRemoveClip={(clipId) => handleRemoveClip(track.id, clipId)}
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

        {stage === 'recording' && (
          <div className="studio-live" data-testid="studio-live">
            <div className="studio-live-head">
              <span className="mono">{recordSec.toFixed(1)}s</span>
              <span>
                {micMuted
                  ? '已静音，这段不会录进去'
                  : peakLevel > 0.002
                    ? '正在听'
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
            {pitchTrack !== null && <PitchTimeline track={pitchTrack} active />}
          </div>
        )}

        {stage === 'working' && (
          <div className="studio-working" data-testid="studio-working">
            <span className="sing-spinner" />
            <span>{message}</span>
          </div>
        )}
      </main>

      <footer className="studio-dock">
        <div className="studio-dock-row">
          <div className="studio-inst-toggle">
            <button
              className="studio-chip"
              onClick={() => setPaletteOpen((open) => !open)}
              data-testid="instrument-toggle"
              aria-expanded={paletteOpen}
            >
              音色 · {findInstrument(instrumentId)?.name ?? '钢琴'}
              <span className="chip-caret">{paletteOpen ? '▾' : '▸'}</span>
            </button>
            <span className="studio-hint-inline">
              {selectedTrack !== undefined ? `改「${selectedTrack.name}」` : '下次录音用'}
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
              disabled={stage === 'working'}
              data-testid="studio-record"
              aria-label={stage === 'recording' ? '停止哼唱' : '开始哼唱'}
            >
              <span className="sing-button-ring" />
              {stage === 'recording' ? (
                <span className="sing-button-sec small">{recordSec.toFixed(1)}</span>
              ) : (
                <span className="sing-button-label">哼一段</span>
              )}
            </button>
          </div>
        </div>

        {paletteOpen && (
          <div className="instrument-row studio-palette" data-testid="instrument-palette">
            {INSTRUMENTS.map((item) => (
              <button
                key={item.id}
                className={`instrument-card${item.id === instrumentId ? ' active' : ''}`}
                onClick={() => handleInstrumentChange(item.id)}
                data-testid={`instrument-${item.id}`}
                aria-pressed={item.id === instrumentId}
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

          <p className="studio-message" data-testid="studio-message">
            {message}
          </p>
          {/*
            这里原来挂着「极简模式 / 高级信息」两个链接，等于在界面上摆了一道
            「我该用哪个」的选择题。产品只有一个界面，其他页面是排查用的，
            用地址直接进，不在界面上露脸。
          */}
        </div>

        {silentWarning && (
          <p className="sing-warn">刚才麦克风几乎没收到声音，检查一下输入设备。</p>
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

/** 时长显示成 0:12.4，比纯秒数好读。 */
function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00.0'
  const minutes = Math.floor(sec / 60)
  const rest = sec - minutes * 60
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`
}
