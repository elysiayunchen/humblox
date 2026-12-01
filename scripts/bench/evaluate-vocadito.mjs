/**
 * 用 Vocadito 跑客观转谱准确率。
 *
 * 对比方式：人工标注的音符 vs 我们转出来的音符，按 MIR 领域惯用的口径匹配
 * （起点差 ≤100ms、音高差 ≤0.5 半音算命中），算 precision / recall / F1，
 * 并单独统计八度错判——那是 Basic Pitch 最容易犯的错。
 *
 * 用法：
 *   1. pnpm dev（另开一个终端）
 *   2. node scripts/bench/evaluate-vocadito.mjs [--limit N]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const DATASET_DIR = join(ROOT, 'data/vocadito')
const REPORT_PATH = join(ROOT, 'data/vocadito-report.json')
// 转谱在调试台（/#/debug）跑：那里有 engine-state 标记和文件上传入口。
// 首页是工作台，没有这两个东西——路由改过一次，这里必须跟着改。
const BASE_URL = process.env.HUMBLOX_URL ?? 'http://127.0.0.1:5273/#/debug'

/** 起点容差，秒。比人耳能分辨的边界宽一点，避免把抖动算成错。 */
const ONSET_TOLERANCE = 0.1
/** 音高容差，半音。0.5 表示半个半音以内都算同一个音。 */
const PITCH_TOLERANCE = 0.5

const limitArgIndex = process.argv.indexOf('--limit')
const LIMIT =
  limitArgIndex >= 0 ? Number(process.argv[limitArgIndex + 1] ?? '0') || 0 : 0

function hzToMidi(hz) {
  return 69 + 12 * Math.log2(hz / 440)
}

/** 递归找出所有音频与标注文件。跳过 macOS 打包时留下的 __MACOSX 副本。 */
function walk(dir, predicate, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__MACOSX' || entry.name.startsWith('._')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full, predicate, out)
    } else if (predicate(entry.name)) {
      out.push(full)
    }
  }
  return out
}

/**
 * Vocadito 的音符标注是两列 CSV：起点（秒）和频率（Hz）。
 * 第一个标注者（A1）的质量更稳定，作为基准。
 */
function loadGroundTruth(csvPath) {
  const text = readFileSync(csvPath, 'utf8')
  const notes = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const parts = trimmed.split(',')
    if (parts.length < 2) continue
    const time = Number(parts[0])
    const frequency = Number(parts[1])
    if (!Number.isFinite(time) || !Number.isFinite(frequency) || frequency <= 0) continue
    notes.push({ start: time, midi: hzToMidi(frequency) })
  }
  notes.sort((a, b) => a.start - b.start)
  return notes
}

/** 一对一匹配，命中要求起点与音高同时落在容差内。 */
function evaluate(detected, truth) {
  const used = new Set()
  let hits = 0
  let octaveErrors = 0

  for (const expected of truth) {
    let bestIndex = -1
    let bestDelta = Number.POSITIVE_INFINITY

    for (let i = 0; i < detected.length; i += 1) {
      if (used.has(i)) continue
      const found = detected[i]
      const onsetDelta = Math.abs(found.start - expected.start)
      if (onsetDelta > ONSET_TOLERANCE) continue
      if (Math.abs(found.midi - expected.midi) > PITCH_TOLERANCE) continue
      if (onsetDelta < bestDelta) {
        bestDelta = onsetDelta
        bestIndex = i
      }
    }

    if (bestIndex >= 0) {
      used.add(bestIndex)
      hits += 1
      continue
    }

    // 没命中，看看是不是被判成了高八度或低八度——这是模型的典型失败模式
    for (let i = 0; i < detected.length; i += 1) {
      if (used.has(i)) continue
      const found = detected[i]
      if (Math.abs(found.start - expected.start) > ONSET_TOLERANCE) continue
      const pitchDelta = Math.abs(found.midi - expected.midi)
      if (Math.abs(pitchDelta - 12) <= 1) {
        octaveErrors += 1
        break
      }
    }
  }

  const precision = detected.length > 0 ? hits / detected.length : 0
  const recall = truth.length > 0 ? hits / truth.length : 0
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  return { hits, precision, recall, f1, octaveErrors }
}

async function readDetected(page) {
  return page.$$eval('[data-testid="note-row"]', (rows) =>
    rows.map((row) => ({
      midi: Number(row.getAttribute('data-midi')),
      start: Number(row.getAttribute('data-start')),
    })),
  )
}

async function main() {
  if (!existsSync(DATASET_DIR)) {
    console.error(`找不到数据集目录：${DATASET_DIR}`)
    console.error('先解压 data/vocadito.zip 到这里。')
    process.exit(1)
  }

  const wavFiles = walk(DATASET_DIR, (name) => name.toLowerCase().endsWith('.wav')).sort()
  const noteFiles = new Map()
  for (const file of walk(DATASET_DIR, (name) => /_notesA1\.csv$/i.test(name))) {
    const id = basename(file).replace(/_notesA1\.csv$/i, '')
    noteFiles.set(id, file)
  }

  const tracks = wavFiles
    .map((wav) => {
      const id = basename(wav).replace(/\.wav$/i, '')
      const notes = noteFiles.get(id)
      return notes === undefined ? null : { id, wav, notes }
    })
    .filter((item) => item !== null)

  if (tracks.length === 0) {
    console.error('没找到配对的音频与标注。检查解压结构。')
    process.exit(1)
  }

  const selected = LIMIT > 0 ? tracks.slice(0, LIMIT) : tracks
  console.log(`共 ${tracks.length} 段，本次评测 ${selected.length} 段\n`)

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage()
  await page.goto(BASE_URL)

  // 模型加载 + 预热，一次性准备好
  await page.waitForSelector('[data-testid="engine-state"][data-state="ready"]', {
    timeout: 120_000,
  })

  const results = []

  for (const [position, track] of selected.entries()) {
    const truth = loadGroundTruth(track.notes)

    // 每次重载页面，避免上一次的结果混进来（模型走 HTTP 缓存，加载很快）。
    // 必须用 reload 不能用 goto：同一地址的 goto 是同文档导航，Chrome 根本不重载，
    // 上一段的识别结果会留在页面上，第二段就报「找不到 metrics」。
    await page.reload()
    await page.waitForSelector('[data-testid="engine-state"][data-state="ready"]', {
      timeout: 120_000,
    })

    await page.setInputFiles('input[type=file]', track.wav)
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[data-testid="status"]')
        return node !== null && (node.textContent ?? '').includes('识别出')
      },
      undefined,
      { timeout: 120_000 },
    )

    const detected = await readDetected(page)
    const metrics = await page.$eval('[data-testid="metrics"]', (node) => ({
      audioMs: Number(node.getAttribute('data-audio-ms')),
      inferenceMs: Number(node.getAttribute('data-inference-ms')),
      rawCount: Number(node.getAttribute('data-raw-count')),
    }))

    const score = evaluate(detected, truth)
    results.push({
      id: track.id,
      truthNotes: truth.length,
      detectedNotes: detected.length,
      rawCount: metrics.rawCount,
      audioSec: Number((metrics.audioMs / 1000).toFixed(2)),
      inferenceSec: Number((metrics.inferenceMs / 1000).toFixed(2)),
      ...score,
    })

    console.log(
      `[${position + 1}/${selected.length}] ${track.id.padEnd(14)} ` +
        `标注 ${String(truth.length).padStart(3)} · 检出 ${String(detected.length).padStart(3)} · ` +
        `P ${(score.precision * 100).toFixed(0)}% R ${(score.recall * 100).toFixed(0)}% ` +
        `F1 ${(score.f1 * 100).toFixed(0)}% · 八度错 ${score.octaveErrors}`,
    )
  }

  await browser.close()

  const sum = results.reduce(
    (acc, item) => {
      acc.hits += item.hits
      acc.detected += item.detectedNotes
      acc.truth += item.truthNotes
      acc.octaveErrors += item.octaveErrors
      acc.inferenceSec += item.inferenceSec
      acc.audioSec += item.audioSec
      return acc
    },
    { hits: 0, detected: 0, truth: 0, octaveErrors: 0, inferenceSec: 0, audioSec: 0 },
  )

  const precision = sum.detected > 0 ? sum.hits / sum.detected : 0
  const recall = sum.truth > 0 ? sum.hits / sum.truth : 0
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  const realtime = sum.audioSec / Math.max(sum.inferenceSec, 0.001)

  const summary = {
    evaluatedAt: new Date().toISOString(),
    tracks: results.length,
    precision,
    recall,
    f1,
    octaveErrors: sum.octaveErrors,
    octaveErrorRate: sum.truth > 0 ? sum.octaveErrors / sum.truth : 0,
    totalTruthNotes: sum.truth,
    totalDetectedNotes: sum.detected,
    audioSec: Number(sum.audioSec.toFixed(1)),
    inferenceSec: Number(sum.inferenceSec.toFixed(1)),
    realtimeFactor: Number(realtime.toFixed(1)),
    perTrack: results,
  }

  writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2), 'utf8')

  console.log('\n================ 汇总 ================')
  console.log(`段数        ${summary.tracks}`)
  console.log(`Precision   ${(precision * 100).toFixed(1)}%`)
  console.log(`Recall      ${(recall * 100).toFixed(1)}%`)
  console.log(`F1          ${(f1 * 100).toFixed(1)}%`)
  console.log(
    `八度错判    ${sum.octaveErrors} 个（占标注音符 ${(summary.octaveErrorRate * 100).toFixed(1)}%）`,
  )
  console.log(
    `速度        音频 ${summary.audioSec}s / 推理 ${summary.inferenceSec}s = ${summary.realtimeFactor}× 实时`,
  )
  console.log(`报告        ${REPORT_PATH}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
