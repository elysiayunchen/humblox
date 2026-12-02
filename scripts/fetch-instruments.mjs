/**
 * 下载 FluidR3_GM 的乐器音色。
 *
 * 每个音色是一份 MIDI.js soundfont（js 文件里塞满 base64 的 ogg 采样），
 * 2–3.5 MB。29 MB 不适合进仓库，所以由脚本按需取到 public/instruments/，
 * 由 .gitignore 挡在版本控制外。
 *
 * 用法：
 *   node scripts/fetch-instruments.mjs                 # 补齐缺的
 *   node scripts/fetch-instruments.mjs --force         # 全部重下
 *   node scripts/fetch-instruments.mjs --only=flute    # 只处理某一种，逗号分隔可写多个
 *
 * 网络顺序是「代理、直连、代理、直连」四轮：音色在 raw.githubusercontent.com 上，
 * 国内一般要走代理；代理地址取环境变量 HTTPS_PROXY / https_proxy，没设就按本机惯例
 * 试 127.0.0.1:7890。没开代理的机器第一轮会被立刻拒绝，第二轮自动改直连。
 * 先下到 .part 再改名，四轮都失败时原有音色原样保留。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'public/instruments')
const BASE = 'https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/FluidR3_GM'
const PROXY = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? 'http://127.0.0.1:7890'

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
const onlyArg = process.argv.find((arg) => arg.startsWith('--only='))
const only =
  onlyArg === undefined
    ? null
    : new Set(
        onlyArg
          .slice('--only='.length)
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id !== ''),
      )
/** 小于这个大小基本可以判定是下失败或 404 的占位文件 */
const MIN_BYTES = 500_000

const ATTEMPTS = [
  { label: '代理', proxy: PROXY },
  { label: '直连', proxy: null },
  { label: '代理重试', proxy: PROXY },
  { label: '直连重试', proxy: null },
]

function download(url, target, proxy) {
  const args = ['-sS', '-L', '--connect-timeout', '20', '-m', '300', '-o', target]
  if (proxy !== null) {
    args.push('-x', proxy)
  } else {
    // 环境里若设了 HTTPS_PROXY，curl 会自己拿去用；「直连」这一轮必须显式绕开它
    args.push('--noproxy', '*')
  }
  args.push(url)
  execFileSync('curl', args, { stdio: ['ignore', 'ignore', 'pipe'] })
}

function failureReason(error) {
  const stderr = Buffer.isBuffer(error?.stderr) ? error.stderr.toString('utf8').trim() : ''
  return stderr.split('\n')[0] || error?.message || String(error)
}

mkdirSync(OUT_DIR, { recursive: true })

let fetched = 0
let skipped = 0
let failed = 0

for (const instrument of INSTRUMENTS) {
  const id = instrument.id
  if (only !== null && !only.has(id)) continue

  const target = join(OUT_DIR, `${id}.js`)
  if (!force && existsSync(target) && statSync(target).size >= MIN_BYTES) {
    console.log(`跳过 ${id}（已有 ${(statSync(target).size / 1048576).toFixed(1)} MB）`)
    skipped += 1
    continue
  }

  let done = false
  for (const attempt of ATTEMPTS) {
    process.stdout.write(`下载 ${id}（${instrument.name}）· ${attempt.label}… `)
    const part = `${target}.part`
    rmSync(part, { force: true })
    try {
      download(`${BASE}/${id}-ogg.js`, part, attempt.proxy)
      const size = existsSync(part) ? statSync(part).size : 0
      if (size >= MIN_BYTES) {
        renameSync(part, target)
        console.log(`完成 ${(size / 1048576).toFixed(1)} MB`)
        fetched += 1
        done = true
        break
      }
      console.log(`文件不完整（只有 ${size} 字节）`)
    } catch (error) {
      console.log(`失败（${failureReason(error)}）`)
    } finally {
      rmSync(part, { force: true })
    }
  }

  if (!done) {
    console.log(`  ${id} 四轮都没下下来，原有文件保持不动`)
    failed += 1
  }
}

console.log(`\n完成：新下 ${fetched} 个，跳过 ${skipped} 个，失败 ${failed} 个`)
if (failed > 0) process.exit(1)
