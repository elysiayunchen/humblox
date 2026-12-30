import { expect, test, type Page } from '@playwright/test'

/**
 * 工作台的硬指标：
 * 1. 哼一段 → 时间轴上多一条轨、一块积木
 * 2. 积木能拖、能复制、能删
 * 3. 拖完刷新位置还在（自由排版的成果不能一刷就没）
 * 4. 每轨能换音色、能静音
 * 5. 界面上不出现调性 / 音阶 / 和弦 / BPM / 小节（P3 红线）
 */

/** 录一段。假麦克风出的是固定音高的正弦，转谱会稳定给出几个音。 */
async function recordOnce(page: Page, ms = 2400): Promise<void> {
  await page.getByTestId('studio-record').click()
  await page.waitForTimeout(ms)
  await page.getByTestId('studio-record').click()
}

async function waitForTrackCount(page: Page, count: number): Promise<void> {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('[data-testid="track-row"]').length >= expected,
    count,
    { timeout: 120_000 },
  )
}

test('首屏是空工作台，操作只有录音一个', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('studio')).toBeVisible()
  await expect(page.getByTestId('studio-empty')).toBeVisible()
  await expect(page.getByTestId('studio-record')).toBeVisible()

  // 音色面板默认收着，首屏不该摊开十二张卡
  await expect(page.getByTestId('instrument-palette')).toHaveCount(0)
  // 常驻主操作不超过 5 个（D-010）：首屏只有「更多 / 音色 / 播放 / 哼一段」
  const mainButtons = page.locator(
    '.studio-top button:visible, .studio-inst-toggle button:visible, .studio-transport button:visible',
  )
  expect(await mainButtons.count()).toBeLessThanOrEqual(5)

  const text = (await page.getByTestId('studio').innerText()).replace(/\s+/g, '')
  for (const banned of ['调性', '音阶', '和弦', 'BPM', '小节', '量化', '半音']) {
    expect(text).not.toContain(banned)
  }
})

test('窄屏工作台不溢出，播放按钮有足够触控高度', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    overflow: Array.from(document.querySelectorAll<HTMLElement>('*'))
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
      .map((element) => ({
        tag: element.tagName,
        className: typeof element.className === 'string' ? element.className : '',
        right: Math.round(element.getBoundingClientRect().right),
        width: Math.round(element.getBoundingClientRect().width),
      }))
      .slice(-12),
  }))
  expect(widths.document, JSON.stringify(widths.overflow)).toBeLessThanOrEqual(widths.viewport)

  const playButton = await page.getByTestId('studio-play').boundingBox()
  expect(playButton?.height).toBeGreaterThanOrEqual(44)
})

test('录两段、拖动、刷新、复制、换音色', async ({ page }) => {
  await page.goto('/')
  await waitForTrackCount(page, 0)

  // 第一段
  await recordOnce(page)
  await waitForTrackCount(page, 1)
  await expect(page.getByTestId('clip-block')).toHaveCount(1)
  const firstStart = Number(
    await page.getByTestId('clip-block').first().getAttribute('data-start-sec'),
  )
  expect(firstStart).toBe(0)

  // 第二段自动接在后面，不重叠
  await page.waitForTimeout(800)
  await recordOnce(page)
  await waitForTrackCount(page, 2)
  await expect(page.getByTestId('clip-block')).toHaveCount(2)

  // 有内容时也一样不超过 5 个常驻主操作（导出菜单收在「导出」里）
  const mainButtons = page.locator(
    '.studio-top button:visible, .studio-inst-toggle button:visible, .studio-transport button:visible',
  )
  expect(await mainButtons.count()).toBeLessThanOrEqual(5)

  const starts = await page
    .getByTestId('clip-block')
    .evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('data-start-sec'))))
  expect(starts[1]).toBeGreaterThan(starts[0] ?? 0)

  // 拖第一块往右 120px（≈2.6 秒，会吸附到 0.25 的格子）
  const clip = page.getByTestId('clip-block').first()
  const box = await clip.boundingBox()
  expect(box).not.toBeNull()
  const from = { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 120, from.y, { steps: 10 })
  await page.mouse.up()

  const movedTo = Number(await clip.getAttribute('data-start-sec'))
  expect(movedTo).toBeGreaterThan(firstStart + 1)

  // 刷新：位置必须还在，这是「自由排版」的底线
  await page.reload()
  await waitForTrackCount(page, 2)
  const afterReload = Number(
    await page.getByTestId('clip-block').first().getAttribute('data-start-sec'),
  )
  expect(afterReload).toBeCloseTo(movedTo, 1)

  // 选中后复制，多一块
  await page.getByTestId('clip-block').first().click()
  await expect(page.getByTestId('clip-duplicate')).toBeVisible()
  await page.getByTestId('clip-duplicate').click()
  await expect(page.getByTestId('clip-block')).toHaveCount(3)

  // 拉长：拖右边缘，超过录音长度的部分自动循环
  const stretched = page.getByTestId('clip-block').first()
  const beforeDur = Number(await stretched.getAttribute('data-duration-sec'))
  const handleBox = await page.getByTestId('clip-resize').first().boundingBox()
  expect(handleBox).not.toBeNull()
  const hx = (handleBox?.x ?? 0) + (handleBox?.width ?? 0) / 2
  const hy = (handleBox?.y ?? 0) + (handleBox?.height ?? 0) / 2
  await page.mouse.move(hx, hy)
  await page.mouse.down()
  await page.mouse.move(hx + 150, hy, { steps: 10 })
  await page.mouse.up()
  const afterDur = Number(await stretched.getAttribute('data-duration-sec'))
  expect(afterDur).toBeGreaterThan(beforeDur + 1)

  // 换音色：音色属于块。选中第一块换竖琴，另一块仍是钢琴，轨头写「多种音色」
  await page.getByTestId('instrument-toggle').click()
  await expect(page.getByTestId('instrument-palette')).toBeVisible()
  await page.getByTestId('instrument-orchestral_harp').click()
  await expect(page.getByTestId('clip-block').first().locator('.tl-clip-inst')).toHaveText('竖琴', {
    timeout: 90_000,
  })
  await expect(page.getByTestId('clip-block').nth(1).locator('.tl-clip-inst')).toHaveText('钢琴')
  await expect(page.getByTestId('track-row').first().locator('.tl-inst')).toHaveText('多种音色')

  // 刷新后音色也得记住
  await page.reload()
  await waitForTrackCount(page, 2)
  await expect(page.getByTestId('clip-block').first().locator('.tl-clip-inst')).toHaveText('竖琴')
  await expect(page.getByTestId('track-row').first().locator('.tl-inst')).toHaveText('多种音色')

  // 静音。轨头小操作只在悬停/选中时出现（D-010），先悬停再点
  await page.getByTestId('track-row').first().locator('.tl-head').hover()
  const mute = page.getByTestId('track-mute').first()
  await mute.click()
  await expect(page.getByTestId('track-row').first().locator('.tl-head')).toHaveClass(/muted/)
})

test('播放会走播放头，删掉积木工程变空', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)
  await waitForTrackCount(page, 1)

  // 录完会单独回放刚录的这块。等音色真的加载完（状态变成「已经成块」），
  // 再点整首播放；否则第一次加载音色会让播放头停在 0。
  const playButton = page.getByTestId('studio-play')
  await expect(page.getByTestId('studio-message')).toContainText('已经成块', { timeout: 90_000 })
  await expect(playButton).toHaveText(/播放/, { timeout: 60_000 })

  const playhead = page.getByTestId('timeline-playhead')
  await expect(playhead).toBeVisible()
  const before = await playhead.evaluate((node) => (node as HTMLElement).style.transform)

  await playButton.click()
  // 在**播放中途**采样。这段录音只有两秒多，等太久会播完，
  // 播放头停在末尾，值反而和播放前一样（上一版就栽在这儿）
  await page.waitForTimeout(800)
  const during = await playhead.evaluate((node) => (node as HTMLElement).style.transform)
  expect(during).not.toBe(before)
  // 位置应该真的往前走了，不只是换了个字符串
  const moved = Number(/translateX\(([-\d.]+)px\)/.exec(during ?? '')?.[1] ?? '0')
  expect(moved).toBeGreaterThan(4)

  await page.getByTestId('studio-play').click()

  // 删掉唯一一块积木 → 回到空状态
  await page.getByTestId('clip-block').first().click()
  await page.getByTestId('clip-remove').click()
  await expect(page.getByTestId('studio-empty')).toBeVisible()
})

test('连续快速拖两次，两次都生效（写库竞态回归）', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)
  await waitForTrackCount(page, 1)
  // 等自动回放准备完，避免和播放抢写库时机
  await expect(page.getByTestId('studio-message')).toContainText('已经成块', { timeout: 90_000 })
  await expect(page.getByTestId('studio-play')).toHaveText(/播放/, { timeout: 90_000 })

  const clip = page.getByTestId('clip-block').first()
  const originalStart = Number(await clip.getAttribute('data-start-sec'))

  // 第一次拖：往右 92px ≈ 2 秒
  let box = await clip.boundingBox()
  expect(box).not.toBeNull()
  const centerY = (box?.y ?? 0) + (box?.height ?? 0) / 2
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, centerY)
  await page.mouse.down()
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2 + 92, centerY, { steps: 6 })
  await page.mouse.up()

  const afterFirst = Number(await clip.getAttribute('data-start-sec'))
  expect(afterFirst).toBeGreaterThan(originalStart + 1)

  // 第二次拖几乎紧接着：不给后台写库留时间，复现「读-改-写互相覆盖」的竞态
  await page.waitForTimeout(120)
  box = await clip.boundingBox()
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2, centerY)
  await page.mouse.down()
  await page.mouse.move((box?.x ?? 0) + (box?.width ?? 0) / 2 + 92, centerY, { steps: 6 })
  await page.mouse.up()

  const afterSecond = Number(await clip.getAttribute('data-start-sec'))
  // 修复前：第二次写库会把第一次拖的位置抹掉，这条断言必挂
  expect(afterSecond).toBeGreaterThan(afterFirst + 1)

  // 刷新后两次拖动的结果都得在
  await page.reload()
  await waitForTrackCount(page, 1)
  const persisted = Number(
    await page.getByTestId('clip-block').first().getAttribute('data-start-sec'),
  )
  expect(persisted).toBeCloseTo(afterSecond, 1)
})

test('录音时有实时频谱，声音进没进来一眼可见', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('studio-record').click()
  await expect(page.getByTestId('spectrum')).toBeVisible()
  // 停止后面板收起，频谱一起消失
  await page.getByTestId('studio-record').click()
  await expect(page.getByTestId('spectrum')).toHaveCount(0)
})

test('录音中可以静音麦克风再恢复', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('studio-record').click()
  await expect(page.getByTestId('spectrum')).toBeVisible()

  const mute = page.getByTestId('studio-mute')
  await expect(mute).toHaveText('静音')
  await mute.click()
  await expect(mute).toHaveText('恢复录音')
  await expect(mute).toHaveClass(/muted/)
  // 静音后电平塌到 0，用户能亲眼确认现在录不到声音
  await expect(page.locator('.studio-live-head')).toContainText('已静音')

  await mute.click()
  await expect(mute).toHaveText('静音')
  // 恢复后多录一秒，太短的话转谱检不出音符、不会建轨
  await page.waitForTimeout(1200)
  await page.getByTestId('studio-record').click()
  await page.waitForSelector('[data-testid="track-row"]', { timeout: 120_000 })
})

test('删掉积木可以撤销找回', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)
  await waitForTrackCount(page, 1)

  await page.getByTestId('clip-block').first().click()
  await page.getByTestId('clip-remove').click()
  await expect(page.getByTestId('studio-empty')).toBeVisible()

  // 删除不是永别：底部给一条带「撤销」的提示
  await expect(page.getByTestId('studio-undo-toast')).toBeVisible()
  await page.getByTestId('studio-undo').click()
  await waitForTrackCount(page, 1)
  await expect(page.getByTestId('clip-block')).toHaveCount(1)
})

test('片段架能试听、改名、换音色', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)
  await waitForTrackCount(page, 1)

  await page.getByTestId('more-toggle').click()
  await page.getByTestId('more-shelf').click()
  await expect(page.getByTestId('studio-shelf')).toBeVisible()
  await expect(page.getByTestId('shelf-card')).toHaveCount(1)

  // 改名
  await page.getByTestId('shelf-rename').click()
  const input = page.getByTestId('shelf-name-input')
  await input.fill('副歌那句')
  await input.press('Enter')
  await expect(page.getByTestId('shelf-name')).toHaveText('副歌那句')

  // 换音色：这段录音用到的积木跟着换
  await page.getByTestId('shelf-instrument').selectOption('koto')
  await expect(page.getByTestId('clip-block').first().locator('.tl-clip-inst')).toHaveText('古筝', {
    timeout: 90_000,
  })

  // 试听只播这一段，不报错
  await page.getByTestId('shelf-preview').click()
  await expect(page.getByTestId('studio-shelf')).toBeVisible()
  await page.getByTestId('shelf-close').click()
  await expect(page.getByTestId('studio-shelf')).toHaveCount(0)
})

test('片段可以用键盘移动和调整长度', async ({ page }) => {
  await page.goto('/')
  await recordOnce(page)
  await waitForTrackCount(page, 1)
  await expect(page.getByTestId('studio-message')).toContainText('已经成块', { timeout: 90_000 })

  const clip = page.getByTestId('clip-block').first()
  const moveControl = page.getByTestId('clip-keyboard-move').first()
  const startBefore = Number(await clip.getAttribute('data-start-sec'))
  await moveControl.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => Number(await clip.getAttribute('data-start-sec'))).toBeCloseTo(
    startBefore + 0.25,
    2,
  )

  await page.keyboard.press('Shift+ArrowRight')
  await expect.poll(async () => Number(await clip.getAttribute('data-start-sec'))).toBeCloseTo(
    startBefore + 1.25,
    2,
  )

  const durationBefore = Number(await clip.getAttribute('data-duration-sec'))
  const resizeControl = page.getByTestId('clip-resize').first()
  await resizeControl.focus()
  await page.keyboard.press('ArrowRight')
  const expectedDuration = Math.round((durationBefore + 0.25) / 0.25) * 0.25
  await expect.poll(async () => Number(await clip.getAttribute('data-duration-sec'))).toBeCloseTo(
    expectedDuration,
    2,
  )
})

test('麦克风等待状态明确并阻止重复请求', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: () => new Promise<MediaStream>(() => undefined),
    })
  })
  await page.goto('/')
  await page.getByTestId('studio-record').click()

  await expect(page.getByTestId('studio-record')).toBeDisabled()
  await expect(page.getByTestId('studio-working')).toContainText('正在连接麦克风')
  await expect(page.getByTestId('studio-message')).toContainText('请在浏览器提示中允许使用')
})

test('转谱模型首次加载失败后可以重试', async ({ page }) => {
  let modelRequests = 0
  await page.route('**/models/basic-pitch/model.json', async (route) => {
    modelRequests += 1
    if (modelRequests === 1) {
      await route.fulfill({
        status: 503,
        contentType: 'text/plain',
        body: 'temporary model fetch failure',
      })
      return
    }
    await route.continue()
  })

  await page.goto('/')
  const retryButton = page.getByTestId('engine-retry')
  await expect(retryButton).toBeVisible({ timeout: 30_000 })
  await retryButton.click()

  await expect(page.getByTestId('studio-empty-hint')).toContainText('点下面的圆按钮', {
    timeout: 120_000,
  })
  expect(modelRequests).toBeGreaterThanOrEqual(2)
  await expect(page.getByTestId('studio-record')).toBeEnabled()
})

test('录完可以换「明亮 / 忧郁」和「整齐」滑杆，界面只出现大白话', async ({ page }) => {
  await page.goto('/')
  await waitForTrackCount(page, 0)
  await recordOnce(page)
  await waitForTrackCount(page, 1)

  // 录音之前不出现这两个控件，录完才出现
  const mode = page.getByTestId('studio-mode')
  await expect(mode).toBeVisible()
  const before = await mode.inputValue()
  expect(['major', 'minor']).toContain(before)
  const next = before === 'major' ? 'minor' : 'major'
  await mode.selectOption(next)
  await expect(mode).toHaveValue(next)
  await expect(page.getByTestId('studio-message')).toContainText(
    next === 'minor' ? '更忧郁' : '更明亮',
  )

  // 刷新后选择还在（存进工程里，不是只改界面状态）
  await page.waitForTimeout(800)
  await page.reload()
  await waitForTrackCount(page, 1)
  await expect(page.getByTestId('studio-mode')).toHaveValue(next)

  const groove = page.getByTestId('studio-groove')
  await expect(groove).toBeVisible()
  await groove.fill('1')
  await expect(page.getByTestId('studio-message')).toContainText('对齐了 100%')
  await groove.fill('0')
  await expect(page.getByTestId('studio-message')).toContainText('自然')

  const text = (await page.getByTestId('studio').innerText()).replace(/\s+/g, '')
  for (const banned of ['调性', '音阶', '和弦', 'BPM', '小节', '量化', '半音', '大调', '小调']) {
    expect(text).not.toContain(banned)
  }
})
