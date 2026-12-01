/**
 * M0 验证页。
 *
 * 这不是产品界面，是给开发用的技术验证台：喂一段音频进去，看 Basic Pitch
 * 吐出什么音符、花了多少时间。真正的「哼唱台」在 M1 做，走 P4 的三步魔法。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Note as TonalNote } from 'tonal'
import type { RawNote } from '@core/types'
import { playNotes } from '@audio/preview'
import { playInstrument } from '@audio/instruments'
import {
  describeMicError,
  openMicrophone,
  probeMicrophoneEnv,
  type MicEnv,
} from '@audio/microphone'
import { createAudioMonitor, peakToDb, type AudioMonitor } from '@audio/audioMonitor'
import { createPitchTrack, type PitchTrack } from '@audio/pitchTrack'
import { extractWaveform, type WaveformData } from '@core/waveform'
import { SpectrumMeter } from './SpectrumMeter'
import { PitchTimeline } from './PitchTimeline'
import { WaveformNotes } from './WaveformNotes'
import { transcribeAudioBuffer, warmup, type TranscribeResult } from '@transcribe/basicPitch'

type Stage = 'idle' | 'working' | 'done' | 'error'

interface Report extends TranscribeResult {
  label: string
  sourceSampleRate: number
  sourceChannels: number
  wallMs: number
  /** 画波形用的峰值包络 */
  waveform: WaveformData
}

export function App(): React.JSX.Element {
  const [stage, setStage] = useState<Stage>('idle')
  const [message, setMessage] = useState('等待输入')
  const [report, setReport] = useState<Report | null>(null)
  const [recording, setRecording] = useState(false)
  const [engineState, setEngineState] = useState<'warming' | 'ready' | 'error'>('warming')
  const [micEnv, setMicEnv] = useState<MicEnv | null>(null)
  const [selectedDeviceId, setSelectedDeviceId] = useState('')
  const [monitor, setMonitor] = useState<AudioMonitor | null>(null)
  const [pitchTrack, setPitchTrack] = useState<PitchTrack | null>(null)
  const [peakLevel, setPeakLevel] = useState(0)
  const [pitchReadout, setPitchReadout] = useState<string | null>(null)
  const [clipUrl, setClipUrl] = useState<string | null>(null)

  const monitorRef = useRef<AudioMonitor | null>(null)
  const pitchTrackRef = useRef<PitchTrack | null>(null)
  const levelTimerRef = useRef<number | null>(null)
  const clipUrlRef = useRef<string | null>(null)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const playbackRef = useRef<{ stop: () => void } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const resultRef = useRef<HTMLElement | null>(null)

  // 页面一打开就把模型读进来并预热，别让第一次哼唱背上初始化开销
  useEffect(() => {
    let active = true
    warmup().then(
      () => {
        if (active) setEngineState('ready')
      },
      () => {
        if (active) setEngineState('error')
      },
    )
    return () => {
      active = false
    }
  }, [])

  // 先探一遍麦克风环境：该失败的地方，别让人白点一次按钮
  useEffect(() => {
    let active = true
    probeMicrophoneEnv().then((env) => {
      if (active) setMicEnv(env)
    })
    return () => {
      active = false
    }
  }, [])

  const runTranscribe = useCallback(
    async (data: ArrayBuffer, label: string, autoPlay = false) => {
      setStage('working')
      setReport(null)
      setMessage('解码音频……')

      const decodeCtx = new AudioContext()
      try {
        const decoded = await decodeCtx.decodeAudioData(data)
        const sourceSampleRate = decoded.sampleRate
        const sourceChannels = decoded.numberOfChannels

        setMessage('加载模型并推理……')
        const startedAt = performance.now()
        const result = await transcribeAudioBuffer(decoded, (ratio) => {
          setMessage(`推理中 ${Math.round(ratio * 100)}%`)
        })
        const wallMs = performance.now() - startedAt
        const waveform = extractWaveform(decoded)

        setReport({
          ...result,
          label,
          sourceSampleRate,
          sourceChannels,
          wallMs,
          waveform,
        })
        setStage('done')
        setMessage(`识别出 ${result.notes.length} 个音符`)

        // P4 的三步魔法：哼完就该直接听到钢琴版，不该再让人点一次按钮。
        // 只对录音路径自动播；上传文件时还要先看指标，保持手动。
        if (autoPlay && result.notes.length > 0) {
          playbackRef.current?.stop()
          const playback = playInstrument(result.notes)
          playbackRef.current = playback
          setMessage(
            playback.cached
              ? `用钢琴弹出来 ${result.notes.length} 个音符`
              : '首次加载钢琴音色，马上就好……',
          )
          void playback.ready
            .then(() => {
              setMessage(`用钢琴弹出来 ${result.notes.length} 个音符`)
            })
            .catch(() => {
              playbackRef.current = playNotes(result.notes)
              setMessage('钢琴音色加载失败，已退回简单音色')
            })
        }
      } catch (error) {
        setStage('error')
        const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        setMessage(
          /decode|unable|encoding/i.test(raw)
            ? `这段音频解不开（${raw}）。浏览器录出来的格式可能不被支持，改用上传 WAV 文件试试。`
            : raw,
        )
      } finally {
        void decodeCtx.close()
      }
    },
    [],
  )

  const handleFile = useCallback(
    async (file: File) => {
      const data = await file.arrayBuffer()
      await runTranscribe(data, file.name)
    },
    [runTranscribe],
  )

  const stopMonitor = useCallback(() => {
    monitorRef.current?.stop()
    monitorRef.current = null
    if (levelTimerRef.current !== null) {
      window.clearInterval(levelTimerRef.current)
      levelTimerRef.current = null
    }
    setMonitor(null)
    setPitchReadout(null)
  }, [])

  const toggleRecording = useCallback(async () => {
    if (recording) {
      recorderRef.current?.stop()
      return
    }

    try {
      const stream = await openMicrophone(selectedDeviceId === '' ? undefined : selectedDeviceId)
      const preferredType = micEnv?.recorderType ?? ''
      const recorder =
        preferredType === ''
          ? new MediaRecorder(stream)
          : new MediaRecorder(stream, { mimeType: preferredType })
      recorderRef.current = recorder
      chunksRef.current = []
      const startedAt = performance.now()

      // 监看器：频谱看能量分布，音高线看旋律走向
      const audioMonitor = createAudioMonitor(stream)
      monitorRef.current = audioMonitor
      setMonitor(audioMonitor)
      setPeakLevel(0)
      setPitchReadout(null)

      const track = createPitchTrack()
      pitchTrackRef.current = track
      setPitchTrack(track)

      levelTimerRef.current = window.setInterval(() => {
        const sec = (performance.now() - startedAt) / 1000
        const peak = audioMonitor.peak()
        setPeakLevel((previous) => (peak > previous ? peak : previous))

        const pitch = audioMonitor.pitch()
        track.push(sec, pitch === null ? null : pitch.hz)

        const noteText = pitch === null ? null : TonalNote.fromFreq(pitch.hz)
        setPitchReadout(
          pitch === null || noteText === null ? null : `${noteText} · ${pitch.hz.toFixed(1)} Hz`,
        )

        const dbText = peak > 0.001 ? `${peakToDb(peak).toFixed(0)} dB` : '静音'
        const pitchText = noteText === null ? '' : ` · 音高 ${noteText}`
        setMessage(`正在录音 ${sec.toFixed(1)} 秒 · ${dbText}${pitchText}，哼完再点一次停止`)
      }, 100)

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }

      recorder.onstop = () => {
        stopMonitor()
        for (const track of stream.getTracks()) {
          track.stop()
        }
        setRecording(false)

        const recordedSec = (performance.now() - startedAt) / 1000
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || preferredType })

        if (blob.size === 0) {
          setStage('error')
          setMessage(
            `没有录到声音：${recordedSec.toFixed(1)} 秒、0 字节。刚才电平条要是没动过，问题就在麦克风设备或系统静音，不在转谱。`,
          )
          return
        }

        // 留一份原始录音能直接回放：判断「录没录到」，耳朵比任何指标都快
        if (clipUrlRef.current !== null) {
          URL.revokeObjectURL(clipUrlRef.current)
        }
        const url = URL.createObjectURL(blob)
        clipUrlRef.current = url
        setClipUrl(url)

        // 授权之后浏览器才肯给真实设备名，重新探一次
        void probeMicrophoneEnv().then(setMicEnv)

        setStage('working')
        setMessage(
          `录到 ${recordedSec.toFixed(1)} 秒、${(blob.size / 1024).toFixed(0)} KB（${blob.type || '未知格式'}），正在解码……`,
        )
        void blob.arrayBuffer().then(
          (data) => runTranscribe(data, '麦克风录音', true),
          () => {
            setStage('error')
            setMessage('录音数据读不出来，换个浏览器再试。')
          },
        )
      }

      recorder.start()
      setRecording(true)
      setStage('idle')
      setMessage('正在录音 0.0 秒 · 电平静音，哼完再点一次停止')
    } catch (error) {
      stopMonitor()
      setStage('error')
      setMessage(describeMicError(error))
    }
  }, [micEnv, recording, runTranscribe, selectedDeviceId, stopMonitor])

  // 识别完成后把结果滚进视野。窗口小的时候结果在下方，不滚过去就像什么都没发生。
  useEffect(() => {
    if (stage === 'done') {
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [stage])

  const play = useCallback(() => {
    if (report === null) return
    playbackRef.current?.stop()

    const playback = playInstrument(report.notes)
    playbackRef.current = playback
    if (!playback.cached) {
      setMessage('首次加载钢琴音色（约 2.6 MB），马上就好……')
    }

    void playback.ready
      .then(() => {
        setMessage(`用钢琴弹出来 ${report.notes.length} 个音符`)
      })
      .catch((error: unknown) => {
        // 音色挂了也得让人听见旋律，退回振荡器
        playbackRef.current = playNotes(report.notes)
        setStage('error')
        setMessage(
          `钢琴音色加载失败（${error instanceof Error ? error.message : String(error)}），已退回简单音色`,
        )
      })
  }, [report])

  const busy = stage === 'working'

  return (
    <div className="shell">
      <header className="masthead">
        <h1>亨伯 · M0 转谱验证</h1>
        <p>喂一段哼唱进去，看它转出什么音符、花了多长时间。</p>
        <p className="status" data-testid="engine-state" data-state={engineState}>
          {engineState === 'warming'
            ? '引擎预热中……'
            : engineState === 'ready'
              ? '引擎就绪'
              : '引擎加载失败'}
        </p>
        <p>
          <a className="nav-link" href="#/bench">
            去录制基准集 →
          </a>
        </p>
      </header>

      <div className="stage">
        <section className="panel">
          <h2>输入</h2>
          <p className="hint">
            WAV、MP3、M4A、WebM 都行。采样率与声道的转换由程序处理，不用事先准备。
          </p>

          <div className="row">
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void handleFile(file)
                event.target.value = ''
              }}
            />
            <button
              className="primary"
              disabled={busy || recording}
              onClick={() => fileInputRef.current?.click()}
            >
              选一段音频
            </button>
            <button
              className={recording ? 'recording' : ''}
              disabled={busy}
              onClick={() => void toggleRecording()}
            >
              {recording ? '停止录音' : '对着麦克风哼'}
            </button>
            <button disabled={report === null} onClick={play}>
              试听结果
            </button>
          </div>

          <div className="mic-extras">
            {micEnv !== null && micEnv.devices.length > 0 && (
              <label className="field">
                <span>输入设备</span>
                <select
                  value={selectedDeviceId}
                  disabled={recording}
                  onChange={(event) => setSelectedDeviceId(event.target.value)}
                >
                  <option value="">系统默认</option>
                  {micEnv.devices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {(recording || peakLevel > 0 || pitchTrack !== null) && (
              <div
                className="monitor"
                data-testid="audio-monitor"
                data-peak={peakLevel.toFixed(3)}
              >
                {pitchTrack !== null && <PitchTimeline track={pitchTrack} active={recording} />}
                <SpectrumMeter monitor={monitor} active={recording} />
                <div className="monitor-readout">
                  <span className="mono">
                    {peakLevel > 0.001 ? `${peakToDb(peakLevel).toFixed(0)} dB` : '静音'}
                  </span>
                  <span className="mono" data-testid="pitch-readout">
                    {pitchReadout ?? '音高 —'}
                  </span>
                </div>
              </div>
            )}

            {clipUrl !== null && (
              <div className="playback">
                <span>刚才录的</span>
                <audio controls src={clipUrl} />
              </div>
            )}
          </div>

          <MicStatus env={micEnv} />

          <p className={`status${stage === 'error' ? ' error' : ''}`} data-testid="status">
            {message}
          </p>

          {report !== null && (
            <dl
              className="metrics"
              data-testid="metrics"
              data-inference-ms={Math.round(report.inferenceMs)}
              data-audio-ms={Math.round(report.audioMs)}
              data-raw-count={report.rawCount}
              data-note-count={report.notes.length}
              data-backend={report.engine.backend}
              data-model-load-ms={Math.round(report.engine.modelLoadMs)}
            >
              <div className="metric">
                <dt>音频时长</dt>
                <dd>{(report.audioMs / 1000).toFixed(2)} s</dd>
              </div>
              <div className="metric">
                <dt>推理耗时</dt>
                <dd>{(report.inferenceMs / 1000).toFixed(2)} s</dd>
              </div>
              <div className="metric">
                <dt>实时倍率</dt>
                <dd>{(report.audioMs / Math.max(report.inferenceMs, 1)).toFixed(1)}×</dd>
              </div>
              <div className="metric">
                <dt>音符数</dt>
                <dd>{report.notes.length}</dd>
              </div>
              <div className="metric">
                <dt>原始碎片</dt>
                <dd>
                  {report.rawCount} → {report.notes.length}
                </dd>
              </div>
              <div className="metric">
                <dt>引擎</dt>
                <dd style={{ fontSize: 13 }}>{report.engine.backend}</dd>
              </div>
            </dl>
          )}
        </section>

        {report !== null && (
          <section className="panel" ref={resultRef}>
            <h2>识别结果</h2>
            <p className="hint">
              来源 {report.label} · 原始 {report.sourceSampleRate} Hz·
              {report.sourceChannels === 1 ? '单声道' : `${report.sourceChannels} 声道`}
            </p>
            <WaveformNotes waveform={report.waveform} notes={report.notes} />
            <NoteTable notes={report.notes} />
          </section>
        )}
      </div>
    </div>
  )
}

function MicStatus({ env }: { env: MicEnv | null }): React.JSX.Element {
  if (env === null) {
    return <p className="status">正在检查麦克风环境……</p>
  }

  const permissionText =
    env.permission === 'granted'
      ? '已允许'
      : env.permission === 'denied'
        ? '已拒绝'
        : env.permission === 'prompt'
          ? '待询问'
          : '未知'

  // 这四种情况只要命中一条，点按钮就是白点
  const blocking =
    !env.secureContext ||
    !env.hasApi ||
    env.embeddedWebView ||
    env.permission === 'denied' ||
    env.recorderType === ''

  return (
    <div
      className={`mic-check${blocking ? ' warn' : ''}`}
      data-testid="mic-env"
      data-blocking={blocking}
      data-runtime={env.runtime}
    >
      <span>运行环境</span>
      <span data-testid="runtime">{env.runtime}</span>
      <span>{env.secureContext ? '安全上下文' : '非安全上下文'}</span>
      <span>{env.hasApi ? '接口可用' : '接口缺失'}</span>
      <span>权限{permissionText}</span>
      <span>{env.inputCount === 'unknown' ? '设备数未知' : `${env.inputCount} 个输入`}</span>
      <span>{env.recorderType === '' ? '录音格式不支持' : env.recorderType}</span>
      {env.embeddedWebView && (
        <strong>
          当前页面被套在 {env.runtime} 里，不是独立的系统浏览器。这种壳默认不弹麦克风权限框——
          把地址 http://127.0.0.1:5273 复制到 Chrome 地址栏重新打开。
        </strong>
      )}
      {!env.embeddedWebView && !env.secureContext && (
        <strong>不是安全上下文，浏览器直接禁用麦克风。</strong>
      )}
      {env.permission === 'denied' && !env.embeddedWebView && (
        <strong>权限被拒过：点地址栏左侧的图标，把麦克风改成允许，再刷新页面。</strong>
      )}
      {env.recorderType === '' && <strong>这个浏览器不支持 MediaRecorder，录不了音。</strong>}
    </div>
  )
}

function NoteTable({ notes }: { notes: readonly RawNote[] }): React.JSX.Element {  if (notes.length === 0) {
    return (
      <p className="status error">
        一个音符都没识别到。常见原因：录音不到一秒、音量太小，或者环境噪音盖过了哼唱。再试一次——靠近麦克风、哼够两三秒、尽量连成一条线。
      </p>
    )
  }

  const maxDur = Math.max(...notes.map((note) => note.durSeconds))
  const lastNote = notes[notes.length - 1]

  return (
    <table className="notes">
      <thead>
        <tr>
          <th>#</th>
          <th>起点</th>
          <th>时长</th>
          <th>音高</th>
          <th>音分</th>
          <th>波形</th>
        </tr>
      </thead>
      <tbody>
        {notes.map((note, index) => {
          const cents = Math.round((note.midi - Math.round(note.midi)) * 100)
          return (
            <tr
              key={`${index}-${note.startSeconds}`}
              data-testid="note-row"
              data-midi={Math.round(note.midi)}
              data-start={note.startSeconds.toFixed(3)}
            >
              <td>{index + 1}</td>
              <td>{note.startSeconds.toFixed(2)}</td>
              <td>{note.durSeconds.toFixed(2)}</td>
              <td>{TonalNote.fromMidi(Math.round(note.midi))}</td>
              <td>{cents > 0 ? `+${cents}` : cents}</td>
              <td>
                <div className="pitch-bar">
                  <span style={{ width: `${(note.durSeconds / maxDur) * 100}%` }} />
                </div>
              </td>
            </tr>
          )
        })}
      </tbody>
      {lastNote !== undefined && (
        <caption className="status" style={{ textAlign: 'left', paddingTop: 10 }}>
          共 {notes.length} 个音符，最后一个结束于
          {(lastNote.startSeconds + lastNote.durSeconds).toFixed(2)} 秒
        </caption>
      )}
    </table>
  )
}
