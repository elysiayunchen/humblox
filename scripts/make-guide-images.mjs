import { chromium } from '@playwright/test'

/**
 * 生成使用说明的标注图。
 * 标注是注入到页面上的 DOM，位置按元素实时算，页面改版后重跑一次即可。
 *
 * 三张图的分工：
 * - overview：整体界面，多轨，告诉人「东西在哪儿」
 * - clip：单条轨一块积木，讲拖 / 拉 / 复制删除
 * - palette：音色面板展开
 */

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})

const ANNOTATOR = `
  const style = document.createElement('style')
  style.textContent = \`
    .anno-tag {
      position: fixed; z-index: 99999;
      padding: 5px 10px; border-radius: 8px;
      background: #fff; border: 1.5px solid #d4698a; color: #1c1b19;
      font: 12.5px/1.4 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
      white-space: nowrap; box-shadow: 0 2px 10px rgba(0,0,0,.14);
      pointer-events: none;
    }
    .anno-line {
      position: fixed; z-index: 99998; background: #d4698a;
      pointer-events: none; transform-origin: 0 50%;
    }
  \`
  document.head.appendChild(style)
  window.__anno = {
    tag(selector, text, side) {
      const target = document.querySelector(selector)
      if (!target) { console.warn('找不到', selector); return }
      const r = target.getBoundingClientRect()
      const tag = document.createElement('div')
      tag.className = 'anno-tag'
      tag.textContent = text
      document.body.appendChild(tag)
      const tw = tag.offsetWidth, th = tag.offsetHeight
      let left = 0, top = 0, line = null
      if (side === 'top') {
        left = Math.min(Math.max(r.left + r.width / 2 - tw / 2, 8), window.innerWidth - tw - 8)
        top = r.top - th - 24
        line = { x1: r.left + r.width / 2, y1: r.top - 6, x2: r.left + r.width / 2, y2: top + th }
      } else if (side === 'bottom') {
        left = Math.min(Math.max(r.left + r.width / 2 - tw / 2, 8), window.innerWidth - tw - 8)
        top = r.bottom + 24
        line = { x1: r.left + r.width / 2, y1: r.bottom + 6, x2: r.left + r.width / 2, y2: top }
      } else if (side === 'right') {
        left = Math.min(r.right + 24, window.innerWidth - tw - 8)
        top = r.top + r.height / 2 - th / 2
        line = { x1: r.right + 6, y1: r.top + r.height / 2, x2: left, y2: r.top + r.height / 2 }
      } else {
        left = Math.max(r.left - tw - 24, 8)
        top = r.top + r.height / 2 - th / 2
        line = { x1: r.left - 6, y1: r.top + r.height / 2, x2: left + tw, y2: r.top + r.height / 2 }
      }
      tag.style.left = left + 'px'
      tag.style.top = top + 'px'
      if (line) {
        const len = Math.hypot(line.x2 - line.x1, line.y2 - line.y1)
        const angle = Math.atan2(line.y2 - line.y1, line.x2 - line.x1)
        const el = document.createElement('div')
        el.className = 'anno-line'
        el.style.left = line.x1 + 'px'
        el.style.top = line.y1 + 'px'
        el.style.width = len + 'px'
        el.style.height = '1.5px'
        el.style.transform = 'rotate(' + angle + 'rad)'
        document.body.appendChild(el)
      }
    }
  }
`

async function annotate(page, spec) {
  await page.evaluate(ANNOTATOR)
  for (const [selector, text, side] of spec) {
    await page.evaluate(
      ([s, t, sd]) => window.__anno.tag(s, t, sd),
      [selector, text, side],
    )
  }
}

async function record(page, ms = 2200) {
  await page.click('[data-testid="studio-record"]')
  await page.waitForTimeout(ms)
  await page.click('[data-testid="studio-record"]')
}

async function waitIdle(page) {
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="studio-play"]')?.textContent ?? '').includes('播放'),
    undefined,
    { timeout: 90_000 },
  )
}

/* ========== 图 1：整体界面（三段，多轨） ========== */
const ctxA = await browser.newContext({ viewport: { width: 1180, height: 700 } })
const pageA = await ctxA.newPage()
await pageA.goto('http://127.0.0.1:5273/')
await pageA.waitForSelector('[data-testid="studio-record"]')
await pageA.waitForTimeout(2200)

for (let i = 0; i < 3; i += 1) {
  await record(pageA)
  await pageA.waitForFunction(
    (n) => document.querySelectorAll('[data-testid="track-row"]').length >= n,
    i + 1,
    { timeout: 120_000 },
  )
  await pageA.waitForTimeout(500)
}
await waitIdle(pageA)

// 刷新一次让播放头归零，也顺带证明「刷新不丢」
await pageA.reload()
await pageA.waitForSelector('[data-testid="track-row"]')
await pageA.waitForTimeout(1600)
await pageA.mouse.move(10, 10)

await annotate(pageA, [
  ['[data-testid="track-row"]', '一行是一条轨，一块积木 = 一次哼唱', 'top'],
  ['[data-testid="instrument-toggle"]', '点这里换乐器', 'top'],
  ['[data-testid="studio-record"]', '录一段', 'top'],
])
await pageA.waitForTimeout(400)
await pageA.screenshot({ path: 'docs/images/overview.png' })
console.log('图 1 完成（三段，播放头归零）')
await ctxA.close()

/* ========== 图 2：单块积木的操作 ========== */
const ctxB = await browser.newContext({ viewport: { width: 1180, height: 700 } })
const pageB = await ctxB.newPage()
await pageB.goto('http://127.0.0.1:5273/')
await pageB.waitForSelector('[data-testid="studio-record"]')
await pageB.waitForTimeout(2200)
await record(pageB)
await pageB.waitForSelector('[data-testid="track-row"]', { timeout: 120_000 })
await waitIdle(pageB)
await pageB.reload()
await pageB.waitForSelector('[data-testid="track-row"]')
await pageB.waitForTimeout(1600)

await pageB.getByTestId('clip-block').first().click()
// 引导文案会挡住标注，截图时先收起来
await pageB.addStyleTag({ content: '.tl-hint-row { display: none !important; }' })
await pageB.mouse.move(10, 10)
await pageB.waitForTimeout(600)

await annotate(pageB, [
  ['[data-testid="clip-block"]', '按住这里左右拖，换位置', 'top'],
  ['[data-testid="clip-resize"]', '拖最右边这条边，拉长让它重复', 'bottom'],
  ['[data-testid="clip-remove"]', '选中后出现：复制 / 删除', 'right'],
])
await pageB.waitForTimeout(400)
await pageB.screenshot({ path: 'docs/images/clip.png' })
console.log('图 2 完成（单段）')

/* ========== 图 3：音色面板 ========== */
await pageB.reload()
await pageB.waitForSelector('[data-testid="track-row"]')
await pageB.waitForTimeout(1600)
await pageB.click('[data-testid="instrument-toggle"]')
await pageB.waitForTimeout(500)
await pageB.mouse.move(10, 10)

await annotate(pageB, [
  ['[data-testid="instrument-palette"]', '点一张卡片，当前这条轨就换音色', 'top'],
])
await pageB.waitForTimeout(400)
await pageB.screenshot({ path: 'docs/images/palette.png' })
console.log('图 3 完成')
await ctxB.close()

await browser.close()
