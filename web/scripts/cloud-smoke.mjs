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
page.on('pageerror', e => { console.error(e); pageErrors.push(e.message) })
page.on('console', m => {
  if (m.type() !== 'error') return
  // 展示表面允许因数据不足重建失败：页面已做非阻塞提示，忽略浏览器自动打印的网络响应错误。
  if (m.text().startsWith('Failed to load resource') && m.location().url.includes('/api/cloud/surface')) return
  console.error(m.text())
  consoleErrors.push(m.text())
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

async function pickOne(selector, offsets, skip = -1) {
  const box = await page.locator('canvas').first().boundingBox()
  assert.ok(box, '未找到三维画布')
  for (let i = 0; i < offsets.length; i += 1) {
    if (i === skip) continue
    const [x, y] = offsets[i]
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y)
    await page.waitForTimeout(220)
    if (await page.locator(selector).getAttribute('data-picked') === 'true') return i
  }
  return -1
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
  await page.getByLabel('分析巷段').selectOption('6')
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
