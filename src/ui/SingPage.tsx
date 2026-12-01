/**
 * 哼唱台。
 *
 * 这是 humblox 的门面，对应设计原则里的 P4（三步魔法：哼、听、拼）和
 * P6（主界面同时可见的按钮不超过 5 个）。
 *
 * 刻意做得很空：一个按钮，一句提示。指标、设备选择、自检信息全部不在这里——
 * 那些属于 #/debug 的调试台。零乐理的人打开这一页，只该看到「点一下，哼一段」。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RawNote } from '@core/types'
import { extractWaveform, type WaveformData } from '@core/waveform'
import { createAudioMonitor, type AudioMonitor } from '@audio/audioMonitor'
import { createPitchTrack, type PitchTrack } from '@audio/pitchTrack'
import { describeMicError, isEmbeddedWebView, openMicrophone } from '@audio/microphone'
import { playPiano } from '@audio/piano'
import { transcribeAudioBuffer, warmup } from '@transcribe/basicPitch'
import {
  addClip,
  clearProject,
  loadProject,
  type ProjectClip,
  type ProjectFileV1,
} from '@storage/projectStore'
import { PitchTimeline } from './PitchTimeline'
import { WaveformNotes } from './WaveformNotes'

type Stage = 'idle' | 'recording' | 'working' | 'done' | 'error'

/** 录到这么久自动停，避免一直录下去 */
const AUTO_STOP_SEC = 20

export function SingPage(): React.JSX.Element {
  const [stage, setStage] = useState<Stage>('idle')
  const [message, setMessage] = useState('')
  const [notes, setNotes] = useState<RawNote[]>([])
  const [waveform, setWaveform] = useState<WaveformData | null>(null)
  const [recordSec, setRecordSec] = useState(0)
  const [peakLevel, setPeakLevel] = useState(0)
  const [pitchTrack, setPitchTrack] = useState<PitchTrack | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const [silentWarning, setSilentWarning] = useState(false)
  const [project, setProject] = useState<ProjectFileV1 | null>(null)
  const [sensitivity, setSensitivity] = useState(0.5)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const monitorRef = useRef<AudioMonitor | null>(null)
  const pitchTrackRef = useRef<PitchTrack | null>(null)
  const tickerRef = useRef<number | null>(null)
  const autoStopRef = useRef<number | null>(null)
  const playbackRef = useRef<{ stop: () => void } | null>(null)
  const startedAtRef = useRef(0)
  /** 灵敏度也存一份 ref：重转是在定时器里触发的，读 state 会拿到闭包里的旧值 */
  const sensitivityRef = useRef(0.5)
  /** 最近一次录音，改灵敏度时用它重新转谱，不用重录 */
  const lastBlobRef = useRef<Blob | null>(null)
  /** 当前片段在工程里的 id。重转用同一个 id，避免每拖一下滑杆就多出一段 */
  const currentClipIdRef = useRef<string | null>(null)
  const retranscribeTimerRef = useRef<number | null>(null)

  // 页面一打开就把模型读进来并预热，别让第一次哼唱等初始化
  useEffect(() => {
    let active = true
    warmup().then(
      () => {
        if (active) setEngineReady(true)
      },
      () => {
        if (active) setEngineReady(true)
      },
    )
    return () => {
      active = false
    }
  }, [])

  // 打开页面先看看工程里有没有上次哼的东西——关页不丢是 M1 的硬指标
  useEffect(() => {
    let active = true

    void loadProject().then(async (file) => {
      if (!active) return
      setProject(file)

      const latest = file?.clips[file.clips.length - 1]
      if (latest === undefined) return

      setNotes(latest.notes)
      setStage('done')
      setMessage('这是你上次哼的')

      // 把灵敏度和原始录音也接回来，这样直接拖滑杆就能重转，不用重录
      const restoredSensitivity = latest.sensitivity ?? 0.5
      setSensitivity(restoredSensitivity)
      sensitivityRef.current = restoredSensitivity
      lastBlobRef.current = latest.audio
      currentClipIdRef.current = latest.id

      // 波形要从原始录音重建——工程里存的是录音本身，不是画好的图
      try {
        const data = await latest.audio.arrayBuffer()
        const ctx = new AudioContext()
        try {
          const decoded = await ctx.decodeAudioData(data)
          if (active) setWaveform(extractWaveform(decoded))
        } finally {
          void ctx.close()
        }
      } catch {
        // 波形画不出来不影响听
      }
    })

    return () => {
      active = false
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
    stopTicker()
  }, [stopTicker])

  const runTranscribe = useCallback(async (blob: Blob, clipId?: string) => {
    lastBlobRef.current = blob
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

      const usedSensitivity = sensitivityRef.current
      const result = await transcribeAudioBuffer(decoded, undefined, {
        sensitivity: usedSensitivity,
      })
      const wave = extractWaveform(decoded)

      setNotes(result.notes)
      setWaveform(wave)
      setStage('done')

      // 存进工程。重转复用同一个 id——不然每拖一下滑杆工程里就多一段。
      const id = clipId ?? crypto.randomUUID()
      currentClipIdRef.current = id
      try {
        const clip: ProjectClip = {
          id,
          createdAt: Date.now(),
          durationSec: decoded.duration,
          audio: blob,
          audioType: blob.type,
          notes: result.notes,
          sensitivity: usedSensitivity,
          transcribe: {
            rawCount: result.rawCount,
            inferenceMs: result.inferenceMs,
            backend: result.engine.backend,
          },
        }
        setProject(await addClip(clip))
      } catch {
        // 存不进去也得让人听见，忽略
      }

      if (result.notes.length === 0) {
        setMessage('没听出旋律。把灵敏度往右拉一点，或者再哼一次。')
        return
      }

      playbackRef.current?.stop()
      const playback = playPiano(result.notes)
      playbackRef.current = playback
      setMessage(
        playback.cached ? `听听看，${result.notes.length} 个音` : '正在准备钢琴，马上就好……',
      )
      void playback.ready
        .then(() => {
          setMessage(`听听看，${result.notes.length} 个音`)
        })
        .catch(() => {
          setMessage('钢琴音色加载失败，检查一下音色文件在不在')
        })
    } catch (error) {
      setStage('error')
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [])

  /**
   * 拖滑杆 → 拿刚才那段录音重转 → 直接弹出来。
   * 用 450ms 防抖：拖的过程中不跑，停手才跑一次，不然推理会把主线程占满。
   */
  const handleSensitivityChange = useCallback(
    (value: number) => {
      setSensitivity(value)
      sensitivityRef.current = value

      if (retranscribeTimerRef.current !== null) {
        window.clearTimeout(retranscribeTimerRef.current)
      }
      retranscribeTimerRef.current = window.setTimeout(() => {
        const blob = lastBlobRef.current
        if (blob !== null) {
          void runTranscribe(blob, currentClipIdRef.current ?? undefined)
        }
      }, 450)
    },
    [runTranscribe],
  )

  const startRecording = useCallback(async () => {
    setSilentWarning(false)
    setNotes([])
    setWaveform(null)
    setMessage('')

    try {
      const stream = await openMicrophone()
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      startedAtRef.current = performance.now()

      const audioMonitor = createAudioMonitor(stream)
      monitorRef.current = audioMonitor
      setPeakLevel(0)

      const track = createPitchTrack()
      pitchTrackRef.current = track
      setPitchTrack(track)

      tickerRef.current = window.setInterval(() => {
        const sec = (performance.now() - startedAtRef.current) / 1000
        setRecordSec(sec)
        const peak = audioMonitor.peak()
        setPeakLevel((previous) => (peak > previous ? peak : previous))
        const pitch = audioMonitor.pitch()
        track.push(sec, pitch === null ? null : pitch.hz)
      }, 100)

      autoStopRef.current = window.setTimeout(() => {
        recorder.stop()
      }, AUTO_STOP_SEC * 1000)

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }

      recorder.onstop = () => {
        const recordedSec = (performance.now() - startedAtRef.current) / 1000
        stopMonitor()
        for (const item of stream.getTracks()) {
          item.stop()
        }
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })

        if (blob.size === 0 || recordedSec < 0.4) {
          setStage('idle')
          setMessage('刚才太短了，再哼长一点。')
          return
        }
        if (audioMonitor.peak() < 0.002) {
          setSilentWarning(true)
        }
        void runTranscribe(blob)
      }

      recorder.start()
      setStage('recording')
      setRecordSec(0)
    } catch (error) {
      stopMonitor()
      setStage('error')
      setMessage(describeMicError(error))
    }
  }, [runTranscribe, stopMonitor])

  const stopRecording = useCallback(() => {
    recorderRef.current?.stop()
  }, [])

  const handleMainButton = useCallback(() => {
    if (stage === 'recording') {
      stopRecording()
      return
    }
    if (stage === 'working') return
    void startRecording()
  }, [stage, startRecording, stopRecording])

  const replay = useCallback(() => {
    if (notes.length === 0) return
    playbackRef.current?.stop()
    const playback = playPiano(notes)
    playbackRef.current = playback
    void playback.ready.catch(() => setMessage('钢琴音色加载失败'))
  }, [notes])

  const reset = useCallback(() => {
    playbackRef.current?.stop()
    playbackRef.current = null
    if (retranscribeTimerRef.current !== null) {
      window.clearTimeout(retranscribeTimerRef.current)
      retranscribeTimerRef.current = null
    }
    lastBlobRef.current = null
    currentClipIdRef.current = null
    setNotes([])
    setWaveform(null)
    setPitchTrack(null)
    pitchTrackRef.current = null
    setPeakLevel(0)
    setSilentWarning(false)
    setMessage('')
    setStage('idle')
  }, [])

  const handleClearProject = useCallback(() => {
    if (!window.confirm('清空工程？里面所有录音都会被删掉，找不回来。')) return
    void clearProject().then(() => {
      playbackRef.current?.stop()
      playbackRef.current = null
      setProject(null)
      setNotes([])
      setWaveform(null)
      setPitchTrack(null)
      pitchTrackRef.current = null
      setPeakLevel(0)
      setSilentWarning(false)
      setMessage('')
      setStage('idle')
    })
  }, [])

  const inShell = isEmbeddedWebView()

  return (
    <div className="sing-shell">
      <header className="sing-header">
        <h1>亨伯</h1>
        <p>哼一段，变成乐器。不用懂乐理。</p>
      </header>

      <main className="sing-main">
        {(stage === 'idle' || stage === 'recording') && (
          <>
            <button
              className={`sing-button${stage === 'recording' ? ' recording' : ''}`}
              onClick={handleMainButton}
              data-testid="sing-button"
              aria-label={stage === 'recording' ? '停止哼唱' : '开始哼唱'}
            >
              <span className="sing-button-ring" />
              {stage === 'recording' ? (
                <span className="sing-button-sec">{recordSec.toFixed(1)}</span>
              ) : (
                <>
                  <svg viewBox="0 0 24 24" className="sing-button-icon" aria-hidden="true">
                    <rect x="9" y="3" width="6" height="11" rx="3" stroke="none" />
                    <path
                      d="M5 11a7 7 0 0 0 14 0"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                    <line
                      x1="12"
                      y1="18.5"
                      x2="12"
                      y2="21"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span className="sing-button-label">点一下，哼一段</span>
                </>
              )}
            </button>

            <p className="sing-hint">
              {stage === 'recording'
                ? '正在听……哼完再点一次'
                : engineReady
                  ? '哼完停一下，马上就能听到钢琴版'
                  : '正在准备……'}
            </p>
          </>
        )}

        {stage === 'recording' && pitchTrack !== null && (
          <div className="sing-live">
            <PitchTimeline track={pitchTrack} active />
            <span className="sing-level">
              {peakLevel > 0.002 ? '有声音' : '太安静了，靠近麦克风'}
            </span>
          </div>
        )}

        {stage === 'working' && (
          <div className="sing-working" data-testid="sing-working">
            <span className="sing-spinner" />
            <p>{message}</p>
          </div>
        )}

        {stage === 'done' && (
          <div className="sing-result" data-testid="sing-result">
            {pitchTrack !== null && (
              <div className="sing-visual">
                <PitchTimeline track={pitchTrack} active={false} />
              </div>
            )}
            {waveform !== null && <WaveformNotes waveform={waveform} notes={notes} />}

            <div className="sing-tune" data-testid="sing-tune">
              <div className="sing-tune-head">
                <span>灵敏度</span>
                <span className="mono" data-testid="sing-sensitivity-value">
                  {sensitivity.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={sensitivity}
                onChange={(event) => handleSensitivityChange(Number(event.target.value))}
                data-testid="sing-sensitivity"
                aria-label="灵敏度"
              />
              <div className="sing-tune-ends">
                <span>只留清楚的音</span>
                <span>细节都收进来</span>
              </div>
            </div>

            <div className="sing-actions">
              <button onClick={replay} data-testid="sing-replay">
                再听一遍
              </button>
              <button className="primary" onClick={reset} data-testid="sing-again">
                再哼一段
              </button>
            </div>
          </div>
        )}

        {stage === 'error' && (
          <div className="sing-error" data-testid="sing-error">
            <p>{message}</p>
            <button onClick={reset}>重来一次</button>
          </div>
        )}

        {silentWarning && stage === 'done' && (
          <p className="sing-warn">刚才麦克风几乎没收到声音，检查一下输入设备。</p>
        )}

        {inShell && (
          <p className="sing-warn">
            这个页面跑在应用内预览面板里，麦克风可能不弹权限框。把地址复制到系统浏览器打开。
          </p>
        )}
      </main>

      <footer className="sing-footer">
        <a href="#/debug">高级信息</a>
        <span>·</span>
        <a href="#/bench">基准集录制</a>
        {project !== null && project.clips.length > 0 && (
          <>
            <span>·</span>
            <span data-testid="sing-project-count">工程 {project.clips.length} 段</span>
            <button className="sing-link-button" onClick={handleClearProject}>
              清空
            </button>
          </>
        )}
      </footer>
    </div>
  )
}
