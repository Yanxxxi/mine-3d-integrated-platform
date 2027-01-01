import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { chromium } from 'playwright-core'

const baseURL = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:8765').replace(/\/+$/, '')
const shotDir = path.resolve(process.env.SMOKE_SHOT_DIR || 'test-results')
const browserCandidates = [
  process.env.SMOKE_BROWSER,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)
const executablePath = browserCandidates.find((candidate) => fs.existsSync(candidate))

if (!executablePath) {
  throw new Error('未找到可用于界面冒烟测试的浏览器，请设置 SMOKE_BROWSER。')
}

fs.mkdirSync(shotDir, { recursive: true })

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--disable-dev-shm-usage',
  ],
})

const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  colorScheme: 'dark',
})
const page = await context.newPage()
page.setDefaultTimeout(15000)

const consoleErrors = []
const pageErrors = []
const volumeRequests = []
page.on('pageerror', e => { console.error(e); pageErrors.push(e.message) })
page.on('console', m => {
  if (m.type() !== 'error') return
  // 展示表面允许因数据不足重建失败：页面已做非阻塞提示，忽略浏览器自动打印的网络响应错误。
  if (m.text().startsWith('Failed to load resource') && m.location().url.includes('/api/cloud/surface')) return
  console.error(m.text())
  consoleErrors.push(m.text())
})
page.on('request', request => {
  if (request.method() !== 'POST') return
  try {
    if (new URL(request.url()).pathname === '/api/cloud/volume') volumeRequests.push(request.postDataJSON())
  } catch {
    // 非 JSON 请求体不参与体积用例统计。
  }
})

const navigation = page.getByRole('navigation', { name: '功能导航' })
const viewNavigation = page.getByRole('navigation', { name: '场景视角' })
const open = name => navigation.getByRole('button', { name, exact: true }).click()
const click = name => page.getByRole('button', { name, exact: true }).click()
const pressed = async name => page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')

async function capture(name) {
  await page.waitForTimeout(1200)
  await page.screenshot({ path: path.join(shotDir, name + '.png') })
}

function checkSurface(body, label) {
  assert.ok(body && body.byteLength >= 8, label + '：表面响应过短')
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const vertexCount = view.getUint32(0, true)
  const triangleCount = view.getUint32(4, true)
  assert.ok(vertexCount > 0 && triangleCount > 0, label + '：表面为空')
  assert.equal(body.byteLength, 8 + vertexCount * 12 + triangleCount * 12, label + '：表面字节长度不符合约定')
  console.log(label, vertexCount, '顶点', triangleCount, '三角形')
}

async function screenshotDifference(before, after) {
  const first = 'data:image/png;base64,' + before.toString('base64')
  const second = 'data:image/png;base64,' + after.toString('base64')
  return page.evaluate(async ({ first, second }) => {
    const readPixels = async (url) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob())
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      return { width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data }
    }
    const [left, right] = await Promise.all([readPixels(first), readPixels(second)])
    if (left.width !== right.width || left.height !== right.height) return { changedFraction: 1, meanDifference: 255 }
    let changed = 0
    let total = 0
    for (let index = 0; index < left.data.length; index += 4) {
      const difference = Math.abs(left.data[index] - right.data[index])
        + Math.abs(left.data[index + 1] - right.data[index + 1])
        + Math.abs(left.data[index + 2] - right.data[index + 2])
      total += difference
      if (difference > 24) changed += 1
    }
    const pixels = left.width * left.height
    return { changedFraction: changed / pixels, meanDifference: total / (pixels * 3) }
  }, { first, second })
}

async function clickCanvas(offset) {
  const box = await page.locator('canvas').first().boundingBox()
  assert.ok(box, '未找到三维画布')
  await page.mouse.click(box.x + box.width * offset[0], box.y + box.height * offset[1])
  await page.waitForTimeout(220)
}

async function pickOne(selector, offsets, skip = -1) {
  for (let i = 0; i < offsets.length; i += 1) {
    if (i === skip) continue
    await clickCanvas(offsets[i])
    if (await page.locator(selector).getAttribute('data-picked') === 'true') return i
  }
  return -1
}

async function regionPickCount() {
  const counter = page.locator('.measure .pick-meta b')
  await counter.waitFor()
  const count = Number.parseInt((await counter.innerText()).trim(), 10)
  assert.ok(Number.isInteger(count) && count >= 0, '无法读取多点量测的边界点数')
  return count
}

/** 全部通过真实画布点击找到 3 个命中点；返回的屏幕偏移在面积和体积两次量测中复用。 */
async function pickRegionPolygon() {
  const candidates = [
    pickOffsets[0], pickOffsets[1], pickOffsets[3], pickOffsets[2],
    pickOffsets[4], ...pickOffsets.slice(5),
  ]
  const chosen = []
  for (const offset of candidates) {
    if (chosen.length === 3) break
    const before = await regionPickCount()
    await clickCanvas(offset)
    const after = await regionPickCount()
    assert.ok(after === before || after === before + 1, '单次画布点击最多追加一个边界点')
    if (after === before + 1) chosen.push(offset)
  }
  assert.equal(chosen.length, 3, '未能在真实画布上找到 3 个可形成多边形的原始点')
  return chosen
}

function displayNumber(text) {
  const matched = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)
  return matched ? Number(matched[0]) : Number.NaN
}

function metricRow(panel, label) {
  return panel.locator('div').filter({ hasText: label }).first()
}

async function metricNumber(panel, label) {
  const row = metricRow(panel, label)
  assert.ok(await row.count(), '量测结果缺少：' + label)
  return displayNumber(await row.locator('dd').innerText())
}

function shownTolerance(text) {
  const matched = text.replace(/,/g, '').match(/\d+(?:\.(\d+))?/)
  const decimals = matched?.[1]?.length ?? 0
  return 0.5 * 10 ** -decimals + 1e-9
}

function shownMatches(text, expected) {
  const shown = displayNumber(text)
  return Number.isFinite(shown)
    && Math.abs(shown - expected) <= shownTolerance(text) + Math.abs(expected) * 1e-12
}

function shownLength(text, keyword) {
  const normalized = text.replace(/\u00a0/g, ' ').replace(/\u3000/g, ' ')
  const matched = normalized.match(new RegExp(
    keyword + '[^0-9]{0,24}([0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(?:m|米)',
  ))
  return matched ? matched[1] : null
}

async function backendVolume(route, start, end) {
  const response = await fetch(baseURL + '/api/cloud/volume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ route, start, end, reference_area: 10 }),
  })
  const body = await response.json()
  assert.ok(response.ok, `后端体积接口失败（HTTP ${response.status}）：${JSON.stringify(body)}`)
  assert.ok(
    body && Number.isFinite(body.volume) && Number.isFinite(body.covered) && Number.isFinite(body.skipped),
    '后端体积响应缺少 volume/covered/skipped',
  )
  return body
}

function volumeResponseMatches(response, route, start, end) {
  try {
    if (new URL(response.url()).pathname !== '/api/cloud/volume') return false
    if (response.request().method() !== 'POST') return false
    const request = response.request().postDataJSON()
    return Number(request.route) === route && Number(request.start) === start && Number(request.end) === end
  } catch {
    return false
  }
}

async function expectVolumeResponse(route, start, end, action) {
  const pending = page.waitForResponse(
    response => volumeResponseMatches(response, route, start, end),
    { timeout: 120000 },
  )
  await action()
  const response = await pending
  assert.ok(response.ok(), '体积接口 HTTP ' + response.status())
  const body = await response.json()
  assert.ok(
    body && Number.isFinite(body.volume) && Number.isFinite(body.covered) && Number.isFinite(body.skipped),
    '页面调用的体积接口响应缺少 volume/covered/skipped',
  )
  return body
}

async function waitForDisplayedVolume(expected, label, timeout = 120000) {
  const deadline = Date.now() + timeout
  let last = ''
  while (Date.now() < deadline) {
    const value = page.locator('[data-measure="volume-value"]')
    if (await value.count()) {
      last = await value.innerText()
      if (shownMatches(last, expected)) return last
    }
    await page.waitForTimeout(100)
  }
  throw new Error(`${label}：界面体积未更新为后端值 ${expected}（最后显示：${last || '无'}）`)
}

async function waitForVolumeError(label, timeout = 120000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const error = page.locator('[data-measure="volume-error"]')
    if (await error.isVisible()) return (await error.innerText()).trim()
    await page.waitForTimeout(100)
  }
  throw new Error(`${label}：无有效段时应显示 [data-measure="volume-error"]`)
}

async function waitForSelectRange(startSelect, endSelect, start, end, timeout = 15000) {
  const deadline = Date.now() + timeout
  let actual = ''
  while (Date.now() < deadline) {
    try {
      const from = await startSelect.inputValue()
      const to = await endSelect.inputValue()
      actual = `${from}..${to}`
      if (from !== '' && to !== '' && Number(from) === start && Number(to) === end) return
    } catch {
      // 下拉框在模式切换/巷段切换后会重建，继续轮询。
    }
    await page.waitForTimeout(100)
  }
  throw new Error(`里程下拉未变为 [${start}, ${end}]（当前 ${actual}）`)
}

async function assertVolumePanel(expected, label) {
  const valueText = await waitForDisplayedVolume(expected.volume, label)
  assert.equal(
    await page.locator('[data-measure="volume-error"]').count(),
    0,
    label + '：有效区间不应显示无有效段错误',
  )
  const results = page.locator('[data-measure="volume-results"]')
  await results.waitFor()
  assert.ok(await results.locator('[data-measure="volume-value"]').count(), label + '：缺少体积数字元素')
  assert.ok(shownMatches(valueText, expected.volume), `${label}：界面体积 ${valueText} 与后端 ${expected.volume} 不一致`)
  const panelText = await results.innerText()
  let coveredText = shownLength(panelText, '有效')
  let skippedText = shownLength(panelText, '排除')
  if (coveredText === null || skippedText === null) {
    const measureText = await page.locator('.measure').innerText()
    if (coveredText === null) coveredText = shownLength(measureText, '有效')
    if (skippedText === null) skippedText = shownLength(measureText, '排除')
  }
  assert.ok(coveredText !== null, label + '：界面未显示有效长度 covered')
  assert.ok(skippedText !== null, label + '：界面未显示排除长度 skipped')
  assert.ok(shownMatches(coveredText, expected.covered), `${label}：有效长度 ${coveredText} 与后端 ${expected.covered} 不一致`)
  assert.ok(shownMatches(skippedText, expected.skipped), `${label}：排除长度 ${skippedText} 与后端 ${expected.skipped} 不一致`)
  return { coveredText, skippedText }
}

async function findNoValidRange(route, stations) {
  for (let index = 0; index < stations.length - 1; index += 1) {
    const start = stations[index]
    const end = stations[index + 1]
    const result = await backendVolume(route, start, end)
    if (result.covered === 0 && result.skipped > 0) return { start, end, result }
  }
  return null
}

async function findChangedRange(route, stations, whole) {
  const count = stations.length
  const interior = []
  for (let startIndex = 1; startIndex < count - 1; startIndex += 1) {
    for (let endIndex = startIndex + 1; endIndex < count - 1; endIndex += 1) {
      interior.push([startIndex, endIndex])
    }
  }
  const middle = (count - 1) / 2
  interior.sort((a, b) => (
    Math.abs((a[0] + a[1]) / 2 - middle) - Math.abs((b[0] + b[1]) / 2 - middle)
  ))
  for (const [startIndex, endIndex] of interior) {
    const start = stations[startIndex]
    const end = stations[endIndex]
    const result = await backendVolume(route, start, end)
    if (result.covered > 0 && Math.abs(result.volume - whole.volume) > 0.01) return { start, end, result }
  }
  for (let startIndex = 0; startIndex < count - 1; startIndex += 1) {
    for (let endIndex = startIndex + 1; endIndex < count; endIndex += 1) {
      if (startIndex === 0 && endIndex === count - 1) continue
      const start = stations[startIndex]
      const end = stations[endIndex]
      const result = await backendVolume(route, start, end)
      if (result.covered > 0 && Math.abs(result.volume - whole.volume) > 0.01) return { start, end, result }
    }
  }
  throw new Error('未找到可验证“改变起止”且体积有变化的有效子区间')
}

const pickOffsets = [
  [0.5, 0.5], [0.5, 0.43], [0.43, 0.5], [0.57, 0.5], [0.5, 0.57],
  [0.37, 0.46], [0.63, 0.46], [0.37, 0.54], [0.63, 0.54],
  [0.3, 0.5], [0.7, 0.5], [0.5, 0.36], [0.5, 0.64],
  [0.24, 0.42], [0.76, 0.42], [0.24, 0.58], [0.76, 0.58],
  [0.5, 0.28], [0.5, 0.72], [0.2, 0.5], [0.8, 0.5],
]

try {
  const defaultSurfaceResponse = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/cloud/surface' && !url.searchParams.has('dataset_id')
  }, { timeout: 300000 })
  await page.goto(baseURL)

  // 默认页是「三维展示」：左侧首项、无右侧栏、仅有全/地面/地下视角，并自动加载展示表面。
  await page.locator('canvas').waitFor({ timeout: 30000 })
  assert.equal(await navigation.locator('button').first().getAttribute('aria-label'), '三维展示')
  assert.equal(await navigation.getByRole('button', { name: '三维展示', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.sidebar').count(), 0)
  assert.equal(await viewNavigation.getByRole('button').count(), 3)
  assert.equal(
    await page.locator('header').getByRole('navigation', { name: '场景视角' }).count(),
    0,
    '场景视角按钮不应位于页眉',
  )
  const sceneBox = await page.locator('.mine-scene').boundingBox()
  const viewsBox = await viewNavigation.boundingBox()
  const resetBox = await page.getByRole('button', { name: '复位视角', exact: true }).boundingBox()
  assert.ok(sceneBox && viewsBox && resetBox, '未找到三维场景、场景视角或复位视角')
  const sceneRight = sceneBox.x + sceneBox.width
  const sceneBottom = sceneBox.y + sceneBox.height
  const viewsRight = viewsBox.x + viewsBox.width
  const viewsBottom = viewsBox.y + viewsBox.height
  const resetCenterY = resetBox.y + resetBox.height / 2
  assert.ok(
    viewsBox.x >= sceneBox.x && viewsRight <= sceneRight
      && viewsBox.y >= sceneBox.y && viewsBottom <= sceneBottom,
    '场景视角应位于三维场景内',
  )
  assert.ok(
    viewsRight > sceneBox.x + sceneBox.width * 0.6
      && viewsBox.y > sceneBox.y + sceneBox.height * 0.6,
    '场景视角应位于场景右下区域，而不是页眉',
  )
  assert.ok(
    sceneRight - viewsRight < 260 && sceneBottom - viewsBottom < 100,
    '场景视角应贴靠场景右下角，紧邻指南针和复位视角',
  )
  assert.ok(
    resetBox.x >= viewsRight - 2 && resetBox.x - viewsRight < 180,
    '场景视角应与指南针、复位视角处于同一组场景工具条',
  )
  assert.ok(
    Math.abs((viewsBox.y + viewsBox.height / 2) - resetCenterY) < 24,
    '场景视角应与复位视角按钮同一行',
  )
  const defaultSurface = await defaultSurfaceResponse
  assert.ok(defaultSurface.ok(), '默认展示表面 HTTP ' + defaultSurface.status())
  checkSurface(await defaultSurface.body(), '默认展示表面')
  await page.getByText('展示表面仅供浏览', { exact: false }).waitFor({ timeout: 300000 })
  await capture('cloud-presentation-panorama')
  await viewNavigation.getByRole('button', { name: '地面', exact: true }).click()
  await capture('cloud-presentation-ground')
  await viewNavigation.getByRole('button', { name: '地下', exact: true }).click()
  await capture('cloud-presentation-underground')

  // 点云工程直接地下，不再提供视角切换。
  await open('点云工程')
  await page.locator('.engineering svg').first().waitFor({ timeout: 30000 })
  assert.equal(await viewNavigation.count(), 0)
  assert.equal(await page.locator('.sidebar').count(), 1)
  await page.waitForTimeout(400)
  assert.equal(await page.getByText('地表示例', { exact: true }).count(), 0)
  await capture('cloud-engineering')

  // 纵剖点击切换断面，再走工程模型/方量/形变/剖切。
  await click('纵剖')
  const station = page.getByLabel('断面里程')
  const stationBefore = await station.inputValue()
  const chart = page.getByLabel('纵剖面，点击切换断面')
  await chart.waitFor()
  const chartBox = await chart.boundingBox()
  assert.ok(chartBox, '未找到纵剖图')
  await page.mouse.click(chartBox.x + chartBox.width * 0.82, chartBox.y + chartBox.height * 0.5)
  await page.waitForTimeout(300)
  assert.notEqual(await station.inputValue(), stationBefore, '点击纵剖应切换断面里程')
  await capture('cloud-long')

  await click('巷道模型')
  await click('方量')
  await page.getByText('净空体积估算').waitFor()
  await capture('cloud-model')
  const beforeRouteFocus = await page.locator('canvas').first().screenshot()
  await page.getByLabel('分析巷段').selectOption('6')
  await page.waitForTimeout(1000)
  const afterRouteFocus = await page.locator('canvas').first().screenshot()
  const routeFocusDiff = await screenshotDifference(beforeRouteFocus, afterRouteFocus)
  assert.ok(
    routeFocusDiff.changedFraction > 0.05,
    `手动选择巷段07后应自动触发有效的整巷取景变化（画面变化比例 ${routeFocusDiff.changedFraction.toFixed(3)}）`,
  )
  await capture('cloud-route-focus')
  await click('形变')
  await page.getByText(/单期轮廓偏差/).waitFor()
  await click('定位断面')
  await capture('cloud-section')
  if (await page.getByRole('button', { name: '原色点云', exact: true }).count()) await click('原色点云')
  await click('剖面')
  await capture('cloud-rgb')
  await click('三维剖切')
  await capture('cloud-clip')
  await click('取消剖切')

  // 量测：从巷道模型进入时切回高程原始点模式，拾取两个真实点并显示全部结果。
  await click('巷道模型')
  await click('量测')
  await page.locator('[data-measure="hint"]').waitFor()
  assert.equal(await pressed('量测'), 'true')
  assert.equal(await pressed('高程点云'), 'true')
  assert.match(await page.locator('[data-measure="hint"]').innerText(), /拾取点 1/)
  await capture('cloud-measure-start')
  const first = await pickOne('[data-pick="1"]', pickOffsets)
  assert.ok(first >= 0, '未能在画布上拾取点 1')
  assert.equal(await pressed('量测'), 'true')
  assert.notEqual(await page.locator('[data-measure="hint"]').innerText(), '在场景中点击原始点云，拾取点 1')
  const second = await pickOne('[data-pick="2"]', pickOffsets, first)
  assert.ok(second >= 0, '未能在画布上拾取点 2')
  await page.locator('[data-measure="results"]').waitFor()
  for (const label of ['空间距离', '水平距离', '有符号高差', '坡度']) {
    assert.ok(await page.locator('[data-measure="results"]').innerText().then(text => text.includes(label)), '量测结果缺少：' + label)
  }
  await page.locator('.measure-label').waitFor({ state: 'visible' })
  assert.match(await page.locator('.measure-label').innerText(), /距离 .* m/)
  await capture('cloud-measure-two-points')

  // 重测清空两点但保持量测；切换模式自动退出量测。
  await click('重测')
  assert.equal(await page.locator('[data-pick="1"]').getAttribute('data-picked'), 'false')
  assert.equal(await page.locator('[data-pick="2"]').getAttribute('data-picked'), 'false')
  assert.equal(await page.locator('[data-measure="results"]').count(), 0)
  assert.equal(await pressed('量测'), 'true')
  await click('巷道模型')
  assert.equal(await pressed('量测'), 'false')
  assert.equal(await page.locator('.measure').count(), 0)
  await capture('cloud-measure-cleared')

  // 面积：在同样的真实点云场景中从画布自动找到 3 个命中点并依次点击成多边形。
  await click('量测')
  await page.locator('[data-measure="hint"]').waitFor()
  await page.locator('[data-measure-mode="area"]').click()
  assert.equal(await page.locator('[data-measure-mode="area"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await regionPickCount(), 0)
  const polygonOffsets = await pickRegionPolygon()
  assert.equal(await regionPickCount(), 3)
  const regionResults = page.locator('[data-measure="region-results"]')
  const regionError = page.locator('[data-measure="region-error"]')
  await page.locator('[data-measure="region-results"], [data-measure="region-error"]').first().waitFor()
  if (await regionError.count()) throw new Error('面积量测失败：' + await regionError.innerText())
  await regionResults.waitFor()
  const area = await metricNumber(regionResults, '空间面积')
  const horizontalArea = await metricNumber(regionResults, '水平投影面积')
  const perimeter = await metricNumber(regionResults, '空间周长')
  assert.ok(Number.isFinite(area) && area > 0, '面积量测应显示非零空间面积，实际 ' + area)
  assert.ok(Number.isFinite(horizontalArea) && horizontalArea > 0, '面积量测应显示非零水平投影面积')
  assert.ok(Number.isFinite(perimeter) && perimeter > 0, '面积量测应显示非零空间周长')
  await page.locator('.measure-label').waitFor({ state: 'visible' })
  assert.match(await page.locator('.measure-label').innerText(), /^面积 .* m²/)
  await capture('cloud-measure-area')

  // 撤销最后一个边界点：面积结果和场景标签清除；补回同一点后恢复三角形。
  await page.locator('[data-measure-action="undo"]').click()
  assert.equal(await regionPickCount(), 2)
  await regionResults.waitFor({ state: 'detached' })
  await page.waitForFunction(() => !(document.querySelector('.measure-label')?.textContent || '').startsWith('面积 '))
  await clickCanvas(polygonOffsets[2])
  assert.equal(await regionPickCount(), 3)
  await regionResults.waitFor()

  // 采方体积：进入时为空范围，不自动请求整段；先从真实画布点选自动识别，再验证重选、手动整段、里程与缺测。
  const measurePanel = page.locator('.measure')
  const canvasView = page.locator('canvas').first()
  const surveyResponse = await fetch(baseURL + '/api/cloud')
  assert.ok(surveyResponse.ok, '读取泰安样例外围信息失败 HTTP ' + surveyResponse.status)
  const volumeSurvey = await surveyResponse.json()
  const volumeRoutes = volumeSurvey?.routes
  assert.ok(Array.isArray(volumeRoutes) && volumeRoutes.length > 0, '泰安样例缺少巷段信息')
  const stationsFor = route => volumeRoutes[route].stations.map(row => Number(row.s))
  const requestsBeforeVolumeEntry = volumeRequests.length
  await page.locator('[data-measure-mode="volume"]').click()
  assert.equal(await page.locator('[data-measure-mode="volume"]').getAttribute('aria-pressed'), 'true')
  const startSelect = page.getByLabel('起点里程')
  const endSelect = page.getByLabel('终点里程')
  const routeSelect = measurePanel.getByLabel('分析巷段')
  const volumeResults = page.locator('[data-measure="volume-results"]')
  await startSelect.waitFor()
  await endSelect.waitFor()
  assert.equal(await startSelect.inputValue(), '', '进入采方体积模式应为空范围')
  assert.equal(await endSelect.inputValue(), '', '进入采方体积模式不应预设终点')
  assert.equal(await routeSelect.inputValue(), '', '空范围时分析巷段应显示自动识别占位')
  assert.equal(await volumeResults.count(), 0, '进入采方体积模式不应直接显示整段结果')
  const routeOptionTexts = await routeSelect.locator('option').allInnerTexts()
  assert.ok(routeOptionTexts.some(text => text.includes('自动识别')), '体积模式的巷段下拉应保留自动识别占位')
  await page.waitForTimeout(600)
  assert.equal(volumeRequests.length, requestsBeforeVolumeEntry, '进入采方体积模式不应自动请求整段体积')

  async function ensureEmptyVolume() {
    if (await startSelect.inputValue() !== '' || await volumeResults.count() > 0) {
      await measurePanel.getByRole('button', { name: '重选', exact: true }).click()
      await page.waitForFunction(() => {
        const scope = document.querySelector('.measure')
        return scope?.querySelector('select[aria-label="起点里程"]')?.value === ''
          && scope?.querySelector('select[aria-label="终点里程"]')?.value === ''
      })
      await volumeResults.waitFor({ state: 'detached' })
      await page.waitForTimeout(120)
    }
  }

  async function tryVolumePair([firstOffset, secondOffset], options = {}) {
    const { requireDifferentFrom = null, checkStability = false } = options
    const requestsBeforeFirst = volumeRequests.length
    if (checkStability) {
      const beforeFirst = await canvasView.screenshot()
      await clickCanvas(firstOffset)
      if (await startSelect.inputValue() === '') return null
      const afterFirst = await canvasView.screenshot()
      await page.waitForTimeout(1000)
      const settled = await canvasView.screenshot()
      const jump = await screenshotDifference(beforeFirst, afterFirst)
      const drift = await screenshotDifference(afterFirst, settled)
      assert.ok(
        jump.changedFraction < 0.2,
        `首击后画面大幅跳变（变化比例 ${jump.changedFraction.toFixed(3)}），疑似自动触发相机定位`,
      )
      assert.ok(
        drift.changedFraction < 0.03,
        `首击后相机仍在移动（变化比例 ${drift.changedFraction.toFixed(3)}）`,
      )
    } else {
      await clickCanvas(firstOffset)
      if (await startSelect.inputValue() === '') return null
    }
    assert.equal(await endSelect.inputValue(), '', '第一击后只应设置起点，不应自动补终点或整段')
    assert.equal(await volumeResults.count(), 0, '第一击后不应直接出现整段体积结果')
    assert.equal(volumeRequests.length, requestsBeforeFirst, '第一击后不应自动请求整段体积')
    const secondResponse = page.waitForResponse(response => {
      try {
        return new URL(response.url()).pathname === '/api/cloud/volume'
          && response.request().method() === 'POST'
      } catch {
        return false
      }
    }, { timeout: 1200 }).catch(() => null)
    await clickCanvas(secondOffset)
    const response = await secondResponse
    if (!response) return null
    if (!response.ok()) throw new Error('点击起止断面后体积接口 HTTP ' + response.status())
    const request = response.request().postDataJSON()
    const data = await response.json()
    const result = {
      route: Number(request.route),
      start: Number(request.start),
      end: Number(request.end),
      data,
    }
    if (!(data.covered > 0)) return { ...result, accepted: false }
    if (requireDifferentFrom !== null && result.route === requireDifferentFrom) return { ...result, accepted: false }
    return { ...result, accepted: true }
  }

  async function assertNoValidInterval(route, stations, label) {
    const badRange = await findNoValidRange(route, stations)
    assert.ok(badRange, label + '：没有找到有效长度为零的相邻断面区间')
    const body = await expectVolumeResponse(route, badRange.start, badRange.end, async () => {
      await startSelect.selectOption(String(badRange.start))
      await endSelect.selectOption(String(badRange.end))
    })
    assert.equal(body.covered, 0, label + '：该区间应全部无效')
    assert.ok(body.skipped > 0, label + '：该区间应显示排除长度')
    const message = await waitForVolumeError(label)
    assert.ok(message.length > 0, label + '：无有效段错误应有文字提示')
    await volumeResults.waitFor({ state: 'detached' })
    await page.waitForFunction(() => !(document.querySelector('.measure-label')?.textContent || '').trim())
  }

  // 当前相机停在已定位的巷段07中部：两个真实原始点直接点选，让全局匹配自动给出巷段与起止断面。
  const focusedPairs = [
    [[0.5, 0.5], [0.43, 0.5]],
    [[0.57, 0.5], [0.63, 0.46]],
    [[0.5, 0.57], [0.5, 0.64]],
    [[0.37, 0.46], [0.63, 0.46]],
    [[0.3, 0.5], [0.5, 0.36]],
    [[0.5, 0.64], [0.5, 0.72]],
    [[0.63, 0.54], [0.57, 0.5]],
  ]
  let autoSegment = null
  for (const pair of focusedPairs) {
    await ensureEmptyVolume()
    const result = await tryVolumePair(pair)
    if (result?.accepted) {
      autoSegment = result
      break
    }
  }
  assert.ok(autoSegment, '真实画布点选两点后未能自动识别出有效巷段和体积')
  const autoStations = stationsFor(autoSegment.route)
  assert.ok(autoStations.includes(autoSegment.start) && autoStations.includes(autoSegment.end), '自动识别结果应吸附到同一巷段的断面里程')
  assert.ok(autoSegment.start < autoSegment.end, '自动识别后的起止里程应升序')
  const independentAuto = await backendVolume(autoSegment.route, autoSegment.start, autoSegment.end)
  for (const field of ['volume', 'covered', 'skipped']) {
    assert.ok(
      Math.abs(autoSegment.data[field] - independentAuto[field]) <= 1e-9 * Math.max(1, Math.abs(independentAuto[field])),
      `自动识别结果 ${field} 应与 /api/cloud/volume 一致`,
    )
  }
  await waitForSelectRange(startSelect, endSelect, autoSegment.start, autoSegment.end)
  assert.equal(Number(await routeSelect.inputValue()), autoSegment.route, '自动识别后巷段下拉应显示识别出的巷段')
  await assertVolumePanel(autoSegment.data, '自动识别断面')
  await page.locator('.measure-label').waitFor({ state: 'visible' })
  assert.ok((await page.locator('.measure-label').innerText()).trim() !== '', '自动识别体积应显示场景标签')
  await capture('cloud-measure-segment')

  // “重选”清除自动识别的起止断面、体积结果和场景标签，并回到自动识别空范围。
  const requestsBeforeReselect = volumeRequests.length
  await ensureEmptyVolume()
  assert.equal(await startSelect.inputValue(), '')
  assert.equal(await endSelect.inputValue(), '')
  assert.equal(await routeSelect.inputValue(), '')
  await volumeResults.waitFor({ state: 'detached' })
  await page.waitForFunction(() => !(document.querySelector('.measure-label')?.textContent || '').trim())
  await page.waitForTimeout(300)
  assert.equal(volumeRequests.length, requestsBeforeReselect, '“重选”不应自动请求整段体积')

  // 手动选择有缺测的另一个巷段：自动取整段，并验证下拉触发整巷取景。
  let manualRoute = null
  for (let route = 0; route < volumeRoutes.length; route += 1) {
    if (route === autoSegment.route) continue
    const stations = stationsFor(route)
    if (stations.length < 2) continue
    const first = stations[0]
    const last = stations[stations.length - 1]
    const whole = await backendVolume(route, first, last)
    if (whole.covered > 0 && whole.skipped > 0) {
      manualRoute = { route, stations, first, last, whole }
      break
    }
  }
  assert.ok(manualRoute, '泰安样例中未找到可验证整段和缺测排除的其他有效巷段')
  const beforeManualFocus = await canvasView.screenshot()
  const manualWhole = await expectVolumeResponse(
    manualRoute.route,
    manualRoute.first,
    manualRoute.last,
    () => routeSelect.selectOption(String(manualRoute.route)),
  )
  await page.waitForTimeout(1000)
  const afterManualFocus = await canvasView.screenshot()
  const manualFocusDiff = await screenshotDifference(beforeManualFocus, afterManualFocus)
  assert.ok(
    manualFocusDiff.changedFraction > 0.05,
    `体积模式手动选择巷段后应自动定位整巷（画面变化比例 ${manualFocusDiff.changedFraction.toFixed(3)}）`,
  )
  assert.equal(Number(await routeSelect.inputValue()), manualRoute.route)
  await waitForSelectRange(startSelect, endSelect, manualRoute.first, manualRoute.last)
  assert.ok(manualWhole.covered > 0 && manualWhole.skipped > 0, '手动整段应同时包含有效段与排除段')
  assert.ok(
    Math.abs(manualWhole.covered + manualWhole.skipped - (manualRoute.last - manualRoute.first)) < 1e-6,
    '有效长度与排除长度之和应等于整段里程',
  )
  await assertVolumePanel(manualWhole, '手动选择巷段后的整段')
  await capture('cloud-measure-volume')

  // 改变起止里程，自动请求的新结果必须与独立后端查询一致，再用“整段”恢复。
  const alternative = await findChangedRange(manualRoute.route, manualRoute.stations, manualWhole)
  const changedVolume = await expectVolumeResponse(
    manualRoute.route,
    alternative.start,
    alternative.end,
    async () => {
      await startSelect.selectOption(String(alternative.start))
      await endSelect.selectOption(String(alternative.end))
    },
  )
  await waitForSelectRange(startSelect, endSelect, alternative.start, alternative.end)
  await assertVolumePanel(changedVolume, '改变起止里程')
  assert.ok(shownMatches(String(alternative.result.volume), changedVolume.volume), '界面调用结果应与独立后端查询一致')
  const restoredAfterChange = await expectVolumeResponse(
    manualRoute.route,
    manualRoute.first,
    manualRoute.last,
    () => measurePanel.getByRole('button', { name: '整段', exact: true }).click(),
  )
  await waitForSelectRange(startSelect, endSelect, manualRoute.first, manualRoute.last)
  await assertVolumePanel(restoredAfterChange, '改完起止后复原整段')

  // 全部落在无效区间的选择必须显示排除长度和无有效段错误，不显示伪造的零方量。
  await assertNoValidInterval(manualRoute.route, manualRoute.stations, '手动巷段全缺测区间')
  const restoredAfterError = await expectVolumeResponse(
    manualRoute.route,
    manualRoute.first,
    manualRoute.last,
    () => measurePanel.getByRole('button', { name: '整段', exact: true }).click(),
  )
  await waitForSelectRange(startSelect, endSelect, manualRoute.first, manualRoute.last)
  await assertVolumePanel(restoredAfterError, '缺测报错后复原整段')

  // 重选后当前 c.route 仍是刚才手动选的巷段；回到全局取景，用两击自动识别切到另一条巷段。
  await ensureEmptyVolume()
  await page.waitForFunction(() => !(document.querySelector('.measure-label')?.textContent || '').trim())
  await page.getByRole('button', { name: '复位视角', exact: true }).click()
  await page.waitForTimeout(1100)
  const overviewPairs = [
    [[0.22, 0.39], [0.22, 0.45]],
    [[0.22, 0.45], [0.27, 0.51]],
    [[0.37, 0.45], [0.42, 0.51]],
    [[0.32, 0.63], [0.37, 0.63]],
    [[0.37, 0.57], [0.42, 0.57]],
    [[0.52, 0.57], [0.57, 0.57]],
    [[0.77, 0.51], [0.77, 0.57]],
    [[0.22, 0.63], [0.27, 0.63]],
    [[0.32, 0.39], [0.37, 0.39]],
    [[0.67, 0.45], [0.72, 0.45]],
    [[0.52, 0.63], [0.57, 0.63]],
    [[0.57, 0.63], [0.62, 0.63]],
    [[0.72, 0.57], [0.72, 0.63]],
  ]
  let switchedAuto = null
  for (const pair of overviewPairs) {
    await ensureEmptyVolume()
    const result = await tryVolumePair(pair, { requireDifferentFrom: manualRoute.route, checkStability: true })
    if (result?.accepted) {
      switchedAuto = result
      break
    }
  }
  assert.ok(switchedAuto, '全局取景下未能在真实画布上找到可自动切换到的其它巷段')
  assert.notEqual(switchedAuto.route, manualRoute.route, '自动识别应把当前手动巷段切换到实际点选到的其它巷段')
  const switchedStations = stationsFor(switchedAuto.route)
  assert.ok(switchedStations.includes(switchedAuto.start) && switchedStations.includes(switchedAuto.end))
  const independentSwitched = await backendVolume(switchedAuto.route, switchedAuto.start, switchedAuto.end)
  assert.ok(shownMatches(String(independentSwitched.volume), switchedAuto.data.volume), '跨巷段自动识别结果应与后端一致')
  await waitForSelectRange(startSelect, endSelect, switchedAuto.start, switchedAuto.end)
  assert.equal(Number(await routeSelect.inputValue()), switchedAuto.route)
  await assertVolumePanel(switchedAuto.data, '当前巷段不同时的自动识别')

  // 恢复原用巷段07整段，保持后续原测试对分析巷段和定位断面的依赖。
  if (switchedAuto.route !== 6) {
    const restoreStations = stationsFor(6)
    const restoreWhole = await backendVolume(6, restoreStations[0], restoreStations[restoreStations.length - 1])
    const restoredRoute = await expectVolumeResponse(
      6,
      restoreStations[0],
      restoreStations[restoreStations.length - 1],
      () => routeSelect.selectOption('6'),
    )
    await waitForSelectRange(startSelect, endSelect, restoreStations[0], restoreStations[restoreStations.length - 1])
    await assertVolumePanel(restoredRoute, '恢复巷段07整段')
    assert.ok(shownMatches(String(restoreWhole.volume), restoredRoute.volume))
  }
  await click('结束量测')
  assert.equal(await pressed('量测'), 'false')
  assert.equal(await page.locator('.measure').count(), 0)
  assert.equal(
    await page.getByRole('button', { name: '三维剖切', exact: true }).getAttribute('aria-pressed'),
    'false',
    '进入采方体积模式应关闭三维剖切',
  )

  // 离开页面清理；返回后保留巷段与工程状态，再次进入量测从空开始。
  await click('量测')
  await page.locator('[data-measure="hint"]').waitFor()
  const leavePick = await pickOne('[data-pick="1"]', pickOffsets)
  assert.ok(leavePick >= 0, '未能为离开清理测试拾取点')
  await open('三维展示')
  await viewNavigation.getByRole('button', { name: '全景', exact: true }).waitFor()
  assert.equal(await page.locator('.sidebar').count(), 0)
  assert.equal(await page.locator('.measure').count(), 0)
  await open('点云工程')
  await page.locator('.engineering').waitFor()
  await page.waitForTimeout(300)
  assert.equal(await page.getByLabel('分析巷段').inputValue(), '6')
  assert.equal(await pressed('量测'), 'false')
  assert.equal(await page.locator('.measure').count(), 0)
  await click('量测')
  await page.locator('[data-measure="hint"]').waitFor()
  assert.equal(await page.locator('[data-pick="1"]').getAttribute('data-picked'), 'false')
  await click('结束量测')
  assert.equal(await pressed('量测'), 'false')
  assert.equal(await page.locator('.measure').count(), 0)

  // 其他专题页没有视角按钮，原功能仍可用。
  await click('智能问答')
  await page.getByRole('heading', { name: '智能问答', exact: true }).waitFor()
  assert.equal(await viewNavigation.count(), 0)
  await click('制图与报告')
  await page.getByRole('heading', { name: '制图与报告', exact: true }).waitFor()
  assert.equal(await viewNavigation.count(), 0)
  await open('点云工程')
  await page.locator('.engineering').waitFor()
  assert.equal(await page.getByLabel('分析巷段').inputValue(), '6')

  await click('收起导航')
  await capture('cloud-compact')
  await click('展开导航')

  // 选择断面：真实画布单击自动匹配，拖动只旋转视角，不误选；跨巷更新面板与剖面，最后退出不影响导入用例。
  await click('复位视角')
  await page.waitForTimeout(1100)
  const sectionButton = page.getByRole('button', { name: '选择断面', exact: true })
  const routeInput = page.getByLabel('分析巷段')
  const stationInput = page.getByLabel('断面里程')
  const measureButton = page.getByRole('button', { name: '量测', exact: true })
  const [sectionButtonBox, measureButtonBox] = await Promise.all([sectionButton.boundingBox(), measureButton.boundingBox()])
  assert.ok(sectionButtonBox && measureButtonBox, '选择断面按钮应与量测按钮并列可见')
  assert.ok(sectionButtonBox.x + sectionButtonBox.width <= measureButtonBox.x + 1, '选择断面按钮应位于量测按钮左侧')
  assert.equal(await sectionButton.locator('svg').count(), 1, '选择断面按钮应带鼠标箭头图标')
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'false')
  const routeBeforeSection = await routeInput.inputValue()
  const stationBeforeSection = await stationInput.inputValue()
  await click('纵剖')
  assert.equal(await pressed('纵剖'), 'true')
  await sectionButton.click()
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'true')
  assert.equal(await pressed('量测'), 'false')
  await click('量测')
  assert.equal(await pressed('量测'), 'true')
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'false')
  await sectionButton.click()
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'true')
  assert.equal(await pressed('量测'), 'false')
  assert.equal(await page.locator('.measure').count(), 0)
  await click('纵剖')

  const dragBox = await page.locator('canvas').first().boundingBox()
  assert.ok(dragBox, '未找到断面选择画布')
  const beforeDrag = await canvasView.screenshot()
  await page.mouse.move(dragBox.x + dragBox.width * 0.5, dragBox.y + dragBox.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(
    dragBox.x + dragBox.width * 0.58,
    dragBox.y + dragBox.height * 0.54,
    { steps: 12 },
  )
  await page.mouse.up()
  await page.waitForTimeout(800)
  const afterDrag = await canvasView.screenshot()
  const dragDifference = await screenshotDifference(beforeDrag, afterDrag)
  assert.ok(
    dragDifference.changedFraction > 0.03,
    `选择断面工具开启后拖动仍应能旋转视角（画面变化比例 ${dragDifference.changedFraction.toFixed(3)}）`,
  )
  assert.equal(await page.locator('[data-section-point]').count(), 0, '拖动旋转不应被当成断面点选')
  assert.equal(await routeInput.inputValue(), routeBeforeSection)
  assert.equal(await stationInput.inputValue(), stationBeforeSection)
  await click('复位视角')
  await page.waitForTimeout(1100)
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'true', '复位视角不应退出选择断面工具')

  const rawPointResponse = await fetch(baseURL + '/api/cloud/points')
  assert.ok(rawPointResponse.ok, '读取原始点缓冲区失败 HTTP ' + rawPointResponse.status)
  const rawPoints = await rawPointResponse.arrayBuffer()
  const rawPointView = new DataView(rawPoints)

  async function readSectionState() {
    const text = await page.locator('[data-section-point]').innerText()
    const indexMatch = text.match(/原始点\s*#\s*(\d+)/)
    assert.ok(indexMatch, '断面点面板应显示原始点索引')
    const coordinate = label => {
      const matched = text.match(new RegExp(label + '\\s*([-+]?\\d+(?:\\.\\d+)?)'))
      assert.ok(matched, '断面点面板缺少局部坐标：' + label)
      return Number(matched[1])
    }
    return {
      text,
      index: Number(indexMatch[1]),
      point: [coordinate('东'), coordinate('北'), coordinate('高')],
      route: Number(await routeInput.inputValue()),
      station: Number(await stationInput.inputValue()),
    }
  }

  async function verifySectionSelection(pick, label) {
    assert.ok(Number.isInteger(pick.route) && pick.route >= 0 && pick.route < volumeSurvey.routes.length, label + '：巷段索引无效')
    const route = volumeSurvey.routes[pick.route]
    assert.ok(Number.isInteger(pick.station) && pick.station >= 0 && pick.station < route.stations.length, label + '：断面索引无效')
    const row = route.stations[pick.station]
    assert.equal(row.s, pick.station, label + '：station 应为当前巷段 stations 下标（当前等于 s）')
    assert.ok(Number.isInteger(pick.index) && pick.index >= 0 && pick.index * 16 + 16 <= rawPoints.byteLength, label + '：原始点 index 越界')
    const offset = pick.index * 16
    const raw = [
      rawPointView.getFloat32(offset, true),
      rawPointView.getFloat32(offset + 4, true),
      rawPointView.getFloat32(offset + 8, true),
    ]
    for (let axis = 0; axis < 3; axis += 1) {
      assert.equal(
        pick.point[axis].toFixed(3),
        (Math.abs(raw[axis]) < 0.0005 ? 0 : raw[axis]).toFixed(3),
        `${label}：面板点坐标应与原始缓冲区第 ${pick.index} 条记录一致`,
      )
    }
    const sectionResponse = await fetch(baseURL + `/api/cloud/section/${pick.route}/${pick.station}`)
    assert.ok(sectionResponse.ok, `${label}：断面接口 HTTP ${sectionResponse.status}`)
    const samples = await sectionResponse.json()
    assert.ok(Array.isArray(samples) && samples.length > 0, label + '：断面接口应返回散点')
    await page.waitForFunction(
      count => document.querySelectorAll('.cloud-profile .sample-point').length === count,
      samples.length,
    )
    assert.equal(await page.locator('.cloud-profile .sample-point').count(), samples.length, label + '：剖面散点应与断面接口一致')

    const center = row.center
    const right = row.right
    assert.ok(center && right, label + '：选中断面缺少中心或横向')
    const localX = (pick.point[0] - center[0]) * right[0] + (pick.point[1] - center[1]) * right[1]
    const localZ = pick.point[2] - center[2]
    const extent = [...row.outline, ...samples, [localX, localZ]]
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (const [x, z] of extent) {
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z)
      maxZ = Math.max(maxZ, z)
    }
    const spanX = maxX - minX
    const spanZ = maxZ - minZ
    const flat = spanX === 0 && spanZ === 0
    const centerX = (minX + maxX) / 2
    const centerZ = (minZ + maxZ) / 2
    const viewHalfX = Math.max(flat ? 1 : spanX * 0.58, (flat ? 1 : spanZ * 0.58) * (261 / 158))
    const viewHalfZ = viewHalfX / (261 / 158)
    const scale = 261 / (viewHalfX * 2)
    const expectedCx = 44 + (localX - (centerX - viewHalfX)) * scale
    const expectedCy = 23 + ((centerZ + viewHalfZ) - localZ) * scale
    const markerDot = page.locator('[data-section-projection] circle').first()
    await markerDot.waitFor()
    const actualCx = Number(await markerDot.getAttribute('cx'))
    const actualCy = Number(await markerDot.getAttribute('cy'))
    assert.ok(Number.isFinite(actualCx) && Number.isFinite(actualCy), label + '：剖面投影标记缺少坐标')
    assert.ok(
      Math.abs(actualCx - expectedCx) < 0.2 && Math.abs(actualCy - expectedCy) < 0.2,
      `${label}：剖面投影标记位置 (${actualCx}, ${actualCy}) 与点击点投影 (${expectedCx.toFixed(2)}, ${expectedCy.toFixed(2)}) 不一致`,
    )
    return { ...pick, projection: [localX, localZ], samples: samples.length }
  }

  const beforeSectionPick = await canvasView.screenshot()
  const firstSectionResponsePromise = page.waitForResponse(
    response => new URL(response.url()).pathname.startsWith('/api/cloud/section/'),
    { timeout: 15000 },
  )
  await clickCanvas(overviewPairs[0][0])
  const firstSectionResponse = await firstSectionResponsePromise
  assert.ok(firstSectionResponse.ok(), '点选断面后的断面接口 HTTP ' + firstSectionResponse.status())
  await page.locator('[data-section-point]').waitFor()
  await page.waitForFunction(
    previous => document.querySelector('select[aria-label="分析巷段"]')?.value !== previous,
    routeBeforeSection,
  )
  const afterSectionPick = await canvasView.screenshot()
  await page.waitForTimeout(1000)
  const settledSectionPick = await canvasView.screenshot()
  const sectionJump = await screenshotDifference(beforeSectionPick, afterSectionPick)
  const sectionDrift = await screenshotDifference(afterSectionPick, settledSectionPick)
  assert.ok(sectionJump.changedFraction < 0.2, `断面点选后画面大幅跳变（变化比例 ${sectionJump.changedFraction.toFixed(3)}）`)
  assert.ok(sectionDrift.changedFraction < 0.03, `断面点选后相机仍在移动（变化比例 ${sectionDrift.changedFraction.toFixed(3)}）`)
  assert.equal(await pressed('剖面'), 'true', '点选断面后应自动切到剖面页')
  const firstSection = await readSectionState()
  assert.notEqual(String(firstSection.route), routeBeforeSection, '单击原始点应自动跨巷更新分析巷段')
  assert.equal(
    new URL(firstSectionResponse.url()).pathname,
    `/api/cloud/section/${firstSection.route}/${firstSection.station}`,
  )
  await verifySectionSelection(firstSection, '第一次断面选择')

  const secondSectionResponsePromise = page.waitForResponse(
    response => new URL(response.url()).pathname.startsWith('/api/cloud/section/'),
    { timeout: 15000 },
  )
  await clickCanvas(overviewPairs[2][0])
  const secondSectionResponse = await secondSectionResponsePromise
  assert.ok(secondSectionResponse.ok(), '跨巷点选后的断面接口 HTTP ' + secondSectionResponse.status())
  await page.waitForFunction(
    previous => document.querySelector('[data-section-point]')?.innerText !== previous,
    firstSection.text,
  )
  const secondSection = await readSectionState()
  assert.notEqual(secondSection.route, firstSection.route, '连续点选应更新到另一条巷段及对应断面')
  assert.equal(await pressed('剖面'), 'true')
  assert.equal(
    new URL(secondSectionResponse.url()).pathname,
    `/api/cloud/section/${secondSection.route}/${secondSection.station}`,
  )
  await verifySectionSelection(secondSection, '跨巷断面选择')
  await capture('cloud-section-pick')

  // 退出只隐藏点坐标/提示/点标记，保留最后选中的巷段与断面。
  const lastRoute = await routeInput.inputValue()
  const lastStation = await stationInput.inputValue()
  await sectionButton.click()
  assert.equal(await sectionButton.getAttribute('aria-pressed'), 'false')
  assert.equal(await routeInput.inputValue(), lastRoute)
  assert.equal(await stationInput.inputValue(), lastStation)
  assert.equal(await page.locator('[data-section-point]').count(), 0, '退出后应清空点坐标')
  assert.equal(await page.locator('[data-section-projection]').count(), 0, '退出后应清空剖面投影标记')
  assert.equal(await page.locator('[data-section-hint]').count(), 0, '退出后应清空断面提示')

  if (process.env.SMOKE_LAS) {
    for (const source of process.env.SMOKE_LAS.split(path.delimiter)) {
      const importedSurfaceResponse = page.waitForResponse(response => {
        const url = new URL(response.url())
        return url.pathname === '/api/cloud/surface' && url.searchParams.has('dataset_id')
      }, { timeout: 300000 })
      const response = page.waitForResponse(r => r.url().endsWith('/api/cloud/import'), { timeout: 300000 })
      await page.locator('input[type=file]').setInputFiles(source)
      const res = await response
      assert.ok(res.ok(), '导入 HTTP ' + res.status())
      await page.getByText(path.basename(source), { exact: true }).waitFor({ timeout: 30000 })
      await page.getByText(/临时导入/).waitFor({ timeout: 30000 })
      const importedSurface = await importedSurfaceResponse
      if (importedSurface.ok()) {
        checkSurface(await importedSurface.body(), path.basename(source) + ' 展示表面')
      } else {
        console.log(path.basename(source), '展示表面重建失败 HTTP ' + importedSurface.status() + '，仅提示、不影响工程')
        await open('三维展示')
        await page.getByText('展示表面不可用：', { exact: false }).waitFor()
        await open('点云工程')
        await page.locator('.engineering').waitFor()
        await page.waitForTimeout(300)
      }
      const optionCount = await page.getByLabel('分析巷段').locator('option').count()
      assert.ok(optionCount > 0, '导入后没有可建模巷段')
      console.log(path.basename(source), optionCount, '个可建模巷段')
      assert.ok(await page.getByText(path.basename(source), { exact: true }).isVisible())
      await click('巷道模型')
      await click('方量')
      await page.getByText('净空体积估算').waitFor()
      await capture('cloud-imported-' + optionCount)
    }
  }

  assert.deepEqual([...pageErrors, ...consoleErrors], [])
  console.log('cloud smoke passed')
} catch (error) {
  await capture('cloud-failed')
  throw error
} finally {
  await browser.close()
}
