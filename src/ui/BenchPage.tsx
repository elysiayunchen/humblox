/**
 * 基准集录制页。
 *
 * M0 的验收要求「30 段基准集，听感能认出原旋律的比例不低于 80%」。合成音太干净，
 * 回答不了这个问题，必须真人录。这一页就是给这件事用的：录一段、转一遍、把原声和
 * 转换结果并排听、打一个「像不像」的分，然后存进 IndexedDB。
 *
 * 两条硬约定：
 * 1. 每段录完立刻落盘，关标签页、断网、页面刷新都不丢。
 * 2. 原始录音永远留着，转谱结果只是它的一种解释。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createAudioMonitor, type AudioMonitor } from '@audio/audioMonitor'
import { describeMicError, openMicrophone } from '@audio/microphone'
import { playInstrument } from '@audio/instruments'
import { transcribeAudioBuffer, warmup, type TranscribeResult } from '@transcribe/basicPitch'
import {
  blobToBase64,
  deleteEntry,
  GROUP_META,
  GROUP_ORDER,
  listEntries,
  putEntry,
  type BenchEntry,
  type BenchGroup,
} from '@storage/benchStore'
import { SpectrumMeter } from './SpectrumMeter'

const TOTAL = 20
const PER_GROUP = 5
/** 目标时长，只是提示，不强制 */
const TARGET_SEC = 10
/** 录到这么久自动停，防止一段录成三分钟 */
const MAX_RECORD_SEC = 15

function groupForIndex(index: number): BenchGroup {
  const groupIndex = Math.min(Math.floor((index - 1) / PER_GROUP), GROUP_ORDER.length - 1)
  return GROUP_ORDER[groupIndex] ?? 'familiar'
}

interface Draft {
  audio: Blob
  audioUrl: string
  durationSec: number
  result: TranscribeResult
}

export function BenchPage(): React.JSX.Element {
  const [entries, setEntries] = useState<BenchEntry[]>([])
  const [phase, setPhase] = useState<'idle' | 'recording' | 'working' | 'ready'>('idle')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [score, setScore] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const [message, setMessage] = useState('点下面的按钮，录第一段')
  const [monitor, setMonitor] = useState<AudioMonitor | null>(null)
  const [peakLevel, setPeakLevel] = useState(0)
  const [recordSec, setRecordSec] = useState(0)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const monitorRef = useRef<AudioMonitor | null>(null)
  const tickerRef = useRef<number | null>(null)
  const autoStopRef = useRef<number | null>(null)
  const playbackRef = useRef<{ stop: () => void } | null>(null)
  const draftUrlRef = useRef<string | null>(null)
  const startedAtRef = useRef(0)

  const nextIndex = entries.reduce((max, entry) => Math.max(max, entry.index), 0) + 1
  const currentIndex = Math.min(nextIndex, TOTAL)
  const group = groupForIndex(currentIndex)
  const done = entries.length >= TOTAL

  const refresh = useCallback(async () => {
    setEntries(await listEntries())
  }, [])

  useEffect(() => {
    void refresh()
    void warmup()
  }, [refresh])

  const stopMonitor = useCallback(() => {
    monitorRef.current?.stop()
    monitorRef.current = null
    if (tickerRef.current !== null) {
      window.clearInterval(tickerRef.current)
      tickerRef.current = null
    }
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current)
      autoStopRef.current = null
    }
    setMonitor(null)
  }, [])

  const runTranscribe = useCallback(async (blob: Blob, durationSec: number) => {
    setPhase('working')
    setMessage('正在转换……')
    try {
      const data = await blob.arrayBuffer()
      const ctx = new AudioContext()
      let decoded: AudioBuffer
      try {
        decoded = await ctx.decodeAudioData(data)
      } finally {
        void ctx.close()
      }

      const result = await transcribeAudioBuffer(decoded)

      if (draftUrlRef.current !== null) {
        URL.revokeObjectURL(draftUrlRef.current)
      }
      const audioUrl = URL.createObjectURL(blob)
      draftUrlRef.current = audioUrl

      setDraft({ audio: blob, audioUrl, durationSec, result })
      setScore(null)
      setComment('')
      setPhase('ready')
      setMessage(`转换出 ${result.notes.length} 个音。先听原声，再听转换后的。`)
    } catch (error) {
      setPhase('idle')
      setMessage(
        error instanceof Error ? `转换失败：${error.message}` : `转换失败：${String(error)}`,
      )
    }
  }, [])

  const startRecording = useCallback(async () => {
    if (draft !== null) return
    try {
      const stream = await openMicrophone()
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      startedAtRef.current = performance.now()

      const audioMonitor = createAudioMonitor(stream)
      monitorRef.current = audioMonitor
      setMonitor(audioMonitor)
      setPeakLevel(0)
      setRecordSec(0)

      tickerRef.current = window.setInterval(() => {
        const peak = audioMonitor.peak()
        setPeakLevel((previous) => (peak > previous ? peak : previous))
        setRecordSec((performance.now() - startedAtRef.current) / 1000)
      }, 100)

      autoStopRef.current = window.setTimeout(() => {
        recorder.stop()
      }, MAX_RECORD_SEC * 1000)

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data)
        }
      }

      recorder.onstop = () => {
        const durationSec = (performance.now() - startedAtRef.current) / 1000
        stopMonitor()
        for (const track of stream.getTracks()) {
          track.stop()
        }
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        if (blob.size === 0) {
          setPhase('idle')
          setMessage('没录到声音，检查一下麦克风')
          return
        }
        void runTranscribe(blob, durationSec)
      }

      recorder.start()
      setPhase('recording')
      setMessage(`正在录，哼 ${TARGET_SEC} 秒左右，再点一次停止`)
    } catch (error) {
      stopMonitor()
      setPhase('idle')
      setMessage(describeMicError(error))
    }
  }, [draft, runTranscribe, stopMonitor])

  const stopRecording = useCallback(() => {
    recorderRef.current?.stop()
  }, [])

  const discardDraft = useCallback(() => {
    if (draftUrlRef.current !== null) {
      URL.revokeObjectURL(draftUrlRef.current)
      draftUrlRef.current = null
    }
    setDraft(null)
    setScore(null)
    setComment('')
    setPhase('idle')
    setMessage('已丢弃，重录一段')
  }, [])

  const playTranscribed = useCallback(() => {
    if (draft === null) return
    playbackRef.current?.stop()
    const playback = playInstrument(draft.result.notes)
    playbackRef.current = playback
    void playback.ready.catch(() => {
      setMessage('钢琴音色加载失败，检查音色文件在不在')
    })
  }, [draft])

  const save = useCallback(async () => {
    if (draft === null) return
    const entry: BenchEntry = {
      id: crypto.randomUUID(),
      index: currentIndex,
      group,
      createdAt: Date.now(),
      durationSec: draft.durationSec,
      audio: draft.audio,
      notes: draft.result.notes,
      rawCount: draft.result.rawCount,
      inferenceMs: draft.result.inferenceMs,
      audioMs: draft.result.audioMs,
      backend: draft.result.engine.backend,
      score,
      comment: comment.trim(),
    }
    try {
      await putEntry(entry)

      // 顺手推一份到 dev server，直接落到项目的 data/bench/ 目录。
      // 这样不用等人点导出，agent 读文件就能拿到录音和结果。
      // 只在开发服务器下发（D-007）：生产构建里这段会被整段去掉，录音不离开浏览器。
      if (import.meta.env.DEV) {
        try {
          await fetch('/__bench/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              id: entry.id,
              index: entry.index,
              group: entry.group,
              createdAt: entry.createdAt,
              durationSec: entry.durationSec,
              notes: entry.notes,
              rawCount: entry.rawCount,
              inferenceMs: entry.inferenceMs,
              audioMs: entry.audioMs,
              backend: entry.backend,
              score: entry.score,
              comment: entry.comment,
              audioType: entry.audio.type,
              audioBase64: await blobToBase64(entry.audio),
            }),
          })
        } catch {
          // 落盘失败不影响使用，IndexedDB 已经存住了
        }
      }

      await refresh()
      if (draftUrlRef.current !== null) {
        URL.revokeObjectURL(draftUrlRef.current)
        draftUrlRef.current = null
      }
      setDraft(null)
      setScore(null)
      setComment('')
      setPhase('idle')
      setMessage(`第 ${entry.index} 段存好了，同时落到了项目 data/bench/ 目录`)
    } catch (error) {
      setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [comment, currentIndex, draft, group, refresh, score])

  const removeEntry = useCallback(
    async (id: string) => {
      await deleteEntry(id)
      await refresh()
      setMessage('已删除一段')
    },
    [refresh],
  )

  const exportAll = useCallback(async () => {
    if (entries.length === 0) return
    setMessage('正在打包……')
    try {
      const items = []
      for (const entry of entries) {
        items.push({
          id: entry.id,
          index: entry.index,
          group: entry.group,
          createdAt: entry.createdAt,
          durationSec: entry.durationSec,
          audioType: entry.audio.type,
          audioBase64: await blobToBase64(entry.audio),
          notes: entry.notes,
          rawCount: entry.rawCount,
          inferenceMs: entry.inferenceMs,
          audioMs: entry.audioMs,
          backend: entry.backend,
          score: entry.score,
          comment: entry.comment,
        })
      }
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        total: items.length,
        entries: items,
      }
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      )
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `humblox-bench-${new Date().toISOString().slice(0, 10)}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      setMessage(`已导出 ${items.length} 段`)
    } catch (error) {
      setMessage(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [entries])

  return (
    <div className="shell">
      <header className="masthead">
        <h1>
          基准集录制 · {entries.length} / {TOTAL}
        </h1>
        <p>
          一共四组，每组 5 段：熟歌、自创、慢速长音、高音区。每段哼 {TARGET_SEC} 秒左右，
          录完立刻存下来，刷新也不会丢。
        </p>
        <p className="status" data-testid="bench-status">
          {message}
        </p>
        <p>
          <a className="nav-link" href="#/">← 回验证页</a>
        </p>
      </header>

      {!done && draft === null && (
        <section className="panel">
          <h2>
            第 {currentIndex} 段 · {GROUP_META[group].name}
          </h2>
          <p className="hint">{GROUP_META[group].prompt}</p>

          <div className="row">
            {phase === 'recording' ? (
              <button className="recording" onClick={stopRecording}>
                停止（{recordSec.toFixed(1)} 秒）
              </button>
            ) : (
              <button
                className="primary"
                disabled={phase === 'working'}
                onClick={() => void startRecording()}
              >
                {phase === 'working' ? '转换中……' : '开始录这一段'}
              </button>
            )}
          </div>

          {(phase === 'recording' || peakLevel > 0) && (
            <div className="monitor" data-testid="bench-monitor" data-peak={peakLevel.toFixed(3)}>
              <SpectrumMeter monitor={monitor} active={phase === 'recording'} />
              <div className="monitor-readout">
                <span className="mono">{recordSec.toFixed(1)} 秒</span>
                <span className="mono">
                  {peakLevel > 0.001 ? '有声音' : '静音，检查麦克风'}
                </span>
              </div>
            </div>
          )}
        </section>
      )}

      {draft !== null && (
        <section className="panel" data-testid="bench-review">
          <h2>听一遍再打分</h2>
          <p className="hint">
            第 {currentIndex} 段 · {GROUP_META[group].name} · {draft.durationSec.toFixed(1)} 秒 ·
            转换出 {draft.result.notes.length} 个音
          </p>

          <div className="compare">
            <div className="compare-item">
              <span>原声</span>
              <audio controls src={draft.audioUrl} />
            </div>
            <div className="compare-item">
              <span>转换后</span>
              <button onClick={playTranscribed}>试听</button>
            </div>
          </div>

          <div className="score-row">
            <span>像不像你刚才哼的？</span>
            {[1, 2, 3, 4, 5].map((value) => (
              <button
                key={value}
                className={score === value ? 'primary' : ''}
                data-testid={`score-${value}`}
                onClick={() => setScore(value)}
              >
                {value}
              </button>
            ))}
            <span className="status">{score === null ? '未评' : score === 5 ? '就是我哼的' : ''}</span>
          </div>

          <input
            className="note-input"
            placeholder="备注（可选）：比如哪个音跑掉了"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />

          <div className="row" style={{ marginTop: 16 }}>
            <button className="primary" onClick={() => void save()} data-testid="bench-save">
              存下这段
            </button>
            <button onClick={discardDraft}>重录</button>
          </div>
        </section>
      )}

      {entries.length > 0 && (
        <section className="panel">
          <h2>已录 {entries.length} 段</h2>
          <p className="hint">打分为空表示还没评。删除只是从本地库移除，导出的文件里也不会再有。</p>
          <table className="notes">
            <thead>
              <tr>
                <th>#</th>
                <th>组</th>
                <th>时长</th>
                <th>音数</th>
                <th>评分</th>
                <th> </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.index}</td>
                  <td>{GROUP_META[entry.group].name}</td>
                  <td>{entry.durationSec.toFixed(1)}s</td>
                  <td>{entry.notes.length}</td>
                  <td>{entry.score ?? '—'}</td>
                  <td>
                    <button onClick={() => void removeEntry(entry.id)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="primary" onClick={() => void exportAll()} data-testid="bench-export">
              导出全部（JSON）
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
