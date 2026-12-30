import { describe, expect, it } from 'vitest'
import type { ProjectFileV2 } from '@storage/projectStore'
import { parseProjectText, serializeProject } from '@storage/projectFile'

const NOTES = [
  { startSeconds: 0, durSeconds: 0.5, midi: 60, amplitude: 0.8 },
  { startSeconds: 0.5, durSeconds: 0.5, midi: 62, amplitude: 0.7 },
]

function makeProject(): ProjectFileV2 {
  return {
    format: 'humblox-project',
    version: 2,
    savedAt: 1_800_000_000_000,
    sources: [
      {
        id: 'source-1',
        name: '副歌那句',
        createdAt: 1_800_000_000_000,
        durationSec: 2.5,
        audio: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }),
        audioType: 'audio/webm',
        notes: NOTES,
        sensitivity: 0.6,
        transcribe: { rawCount: 4, inferenceMs: 321, backend: 'test' },
        cleaned: true,
      },
    ],
    tracks: [
      {
        id: 'track-1',
        name: '主旋律',
        instrumentId: 'acoustic_grand_piano',
        gain: 1,
        muted: false,
        clips: [
          {
            id: 'clip-1',
            sourceId: 'source-1',
            startSec: 0,
            durationSec: 2.5,
            instrumentId: 'koto',
          },
        ],
      },
    ],
  }
}

describe('工程文件导出导入', () => {
  it('导出的 JSON 自包含：音频变成 base64，录音和积木结构都在', async () => {
    const text = await serializeProject(makeProject())
    const raw = JSON.parse(text) as Record<string, unknown>

    expect(raw.format).toBe('humblox-project')
    expect(raw.version).toBe(2)
    const sources = raw.sources as Array<Record<string, unknown>>
    expect(sources).toHaveLength(1)
    expect(sources[0]?.name).toBe('副歌那句')
    expect(typeof sources[0]?.audioBase64).toBe('string')
    expect(sources[0]?.audioBase64).toBe('AQIDBA==')
    expect('audio' in (sources[0] ?? {})).toBe(false)
    expect(sources[0]?.cleaned).toBe(true)

    const tracks = raw.tracks as Array<Record<string, unknown>>
    const clips = tracks[0]?.clips as Array<Record<string, unknown>>
    expect(clips[0]?.instrumentId).toBe('koto')
  })

  it('导回来能完整还原：音频字节、名字、音符、块的音色都不丢', async () => {
    const restored = await parseProjectText(await serializeProject(makeProject()))

    expect(restored.format).toBe('humblox-project')
    expect(restored.version).toBe(2)
    expect(restored.sources).toHaveLength(1)
    expect(restored.tracks).toHaveLength(1)

    const source = restored.sources[0]
    expect(source?.id).toBe('source-1')
    expect(source?.name).toBe('副歌那句')
    expect(source?.durationSec).toBe(2.5)
    expect(source?.sensitivity).toBe(0.6)
    expect(source?.cleaned).toBe(true)
    expect(source?.notes).toEqual(NOTES)
    expect(source?.audio.type).toBe('audio/webm')
    expect(new Uint8Array(await source!.audio.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    )

    expect(restored.tracks[0]?.clips[0]?.instrumentId).toBe('koto')
  })

  it('不是 JSON 的文件给出明确错误', async () => {
    await expect(parseProjectText('这不是 JSON')).rejects.toThrow(/不是工程文件/)
  })

  it('别家 JSON 不会被当成工程文件', async () => {
    await expect(
      parseProjectText(JSON.stringify({ format: 'something-else', version: 2 })),
    ).rejects.toThrow(/不是亨伯的工程文件/)
  })

  it('积木指向不存在的录音时整份拒绝，不把脏数据塞进界面', async () => {
    const text = await serializeProject(makeProject())
    const raw = JSON.parse(text) as { tracks: Array<{ clips: Array<{ sourceId: string }> }> }
    raw.tracks[0]!.clips[0]!.sourceId = 'missing-source'
    await expect(parseProjectText(JSON.stringify(raw))).rejects.toThrow(/指向的录音不存在/)
  })

  it('音符里混进 NaN 这类坏数字也会被拦住', async () => {
    const project = makeProject()
    const text = await serializeProject(project)
    const raw = JSON.parse(text) as { sources: Array<{ notes: Array<Record<string, unknown>> }> }
    raw.sources[0]!.notes[0]!['midi'] = 'sixty'
    await expect(parseProjectText(JSON.stringify(raw))).rejects.toThrow(/不是有效数字/)
  })

  it('M3 新增的整首歌调、整齐度、原始音符与分析结果能完整往返', async () => {
    const project = makeProject()
    const analysis = {
      key: { tonic: 'G', mode: 'major' as const },
      keyConfidence: 0.82,
      alternative: { tonic: 'E', mode: 'minor' as const },
      bpm: 118.5,
      originSec: 0.07,
      beatConfidence: 0.64,
    }
    project.songKey = { tonic: 'C', mode: 'minor' }
    project.groove = 0.45
    project.sources[0]!.rawNotes = NOTES
    project.sources[0]!.analysis = analysis

    const restored = await parseProjectText(await serializeProject(project))

    expect(restored.songKey).toEqual({ tonic: 'C', mode: 'minor' })
    expect(restored.groove).toBe(0.45)
    expect(restored.sources[0]?.rawNotes).toEqual(NOTES)
    expect(restored.sources[0]?.analysis).toEqual(analysis)
  })

  it('老工程没有 M3 字段照样能读；坏调性被忽略、整齐度被夹回 0–1，不拦整份工程', async () => {
    const raw = JSON.parse(await serializeProject(makeProject())) as Record<string, unknown>
    const legacy = await parseProjectText(JSON.stringify(raw))
    expect(legacy.songKey).toBeUndefined()
    expect(legacy.groove).toBeUndefined()
    expect(legacy.sources[0]?.rawNotes).toBeUndefined()
    expect(legacy.sources[0]?.analysis).toBeUndefined()

    raw.songKey = { tonic: 'H', mode: 'dorian' }
    raw.groove = 7
    raw.sources = [
      { ...(raw.sources as Array<Record<string, unknown>>)[0], analysis: { key: 'C', bpm: 'x' } },
    ]
    const tolerant = await parseProjectText(JSON.stringify(raw))
    expect(tolerant.songKey).toBeUndefined()
    expect(tolerant.groove).toBe(1)
    expect(tolerant.sources[0]?.analysis).toBeUndefined()
  })
})
