/**
 * 把 Basic Pitch 的模型文件从 node_modules 同步到 public/models/basic-pitch/。
 *
 * 模型随应用一起发布，所以必须落在 public 里；但它本身是 npm 包的产物，
 * 不该手工维护。升级 @spotify/basic-pitch 之后跑一次：
 *   node scripts/bench/sync-model.mjs
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')
const sourceDir = join(projectRoot, 'node_modules/@spotify/basic-pitch/model')
const targetDir = join(projectRoot, 'public/models/basic-pitch')

mkdirSync(targetDir, { recursive: true })

let count = 0
for (const file of readdirSync(sourceDir)) {
  copyFileSync(join(sourceDir, file), join(targetDir, file))
  console.log(`同步 ${file}`)
  count += 1
}

console.log(`\n共 ${count} 个文件，目标目录 ${targetDir}`)
