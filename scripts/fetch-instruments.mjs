/**
 * 下载 FluidR3_GM 的乐器音色。
 *
 * 每个音色是一份 MIDI.js soundfont（js 文件里塞满 base64 的 ogg 采样），
 * 2–3.5 MB。29 MB 不适合进仓库，所以由脚本按需取到 public/instruments/，
 * 由 .gitignore 挡在版本控制外。
 *
 * 用法：
 *   node scripts/fetch-instruments.mjs            # 补齐缺的
 *   node scripts/fetch-instruments.mjs --force    # 全部重下
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'public/instruments')
const BASE = 'https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/FluidR3_GM'
const PROXY = process.env.HTTPS_PROXY ?? 'http://127.0.0.1:7890'

/**
 * 挑的这十二种对应 PLAN 6.7 的心情映射：
 * 温柔（钢琴、竖琴）、清新（木吉他）、热血（电吉他、铜管）、
 * 忧郁（弦乐、电钢琴）、空灵（合成器垫、音乐盒）、国风（笛、古筝），另加贝斯打底。
 */
export const INSTRUMENTS = [
  { id: 'acoustic_grand_piano', name: '钢琴', mood: '温柔' },
  { id: 'orchestral_harp', name: '竖琴', mood: '温柔' },
  { id: 'acoustic_guitar_steel', name: '木吉他', mood: '清新' },
  { id: 'electric_guitar_clean', name: '电吉他', mood: '热血' },
  { id: 'string_ensemble_1', name: '弦乐', mood: '忧郁' },
  { id: 'electric_piano_1', name: '电钢琴', mood: '忧郁' },
  { id: 'music_box', name: '音乐盒', mood: '空灵' },
  { id: 'pad_2_warm', name: '合成器', mood: '空灵' },
  { id: 'flute', name: '长笛', mood: '国风' },
  { id: 'koto', name: '古筝', mood: '国风' },
  { id: 'brass_section', name: '铜管', mood: '热血' },
  { id: 'acoustic_bass', name: '贝斯', mood: '低音' },
]

const force = process.argv.includes('--force')
/** 小于这个大小基本可以判定是下失败或 404 的占位文件 */
const MIN_BYTES = 500_000

mkdirSync(OUT_DIR, { recursive: true })

let fetched = 0
let skipped = 0
let failed = 0

for (const instrument of INSTRUMENTS) {
  const target = join(OUT_DIR, `${instrument.id}.js`)

  if (!force && existsSync(target) && statSync(target).size >= MIN_BYTES) {
    console.log(`跳过 ${instrument.id}（已有 ${(statSync(target).size / 1048576).toFixed(1)} MB）`)
    skipped += 1
    continue
  }

  process.stdout.write(`下载 ${instrument.id}（${instrument.name}）… `)
  try {
    execFileSync(
      'curl',
      [
        '-sL',
        '-x',
        PROXY,
        '--tlsv1.2',
        '-m',
        '300',
        '-o',
        target,
        `${BASE}/${instrument.id}-ogg.js`,
      ],
      { stdio: 'inherit' },
    )
    const size = existsSync(target) ? statSync(target).size : 0
    if (size < MIN_BYTES) {
      console.log(`失败（只有 ${size} 字节）`)
      failed += 1
    } else {
      console.log(`完成 ${(size / 1048576).toFixed(1)} MB`)
      fetched += 1
    }
  } catch (error) {
    console.log('失败', error instanceof Error ? error.message : error)
    failed += 1
  }
}

console.log(`\n完成：新下 ${fetched} 个，跳过 ${skipped} 个，失败 ${failed} 个`)
if (failed > 0) process.exit(1)
