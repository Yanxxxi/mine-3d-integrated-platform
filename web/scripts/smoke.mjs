import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { chromium } from 'playwright-core'

const baseURL = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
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
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
let connected = false
const topic = { id: 'check', name: '接口测试', unit: 'm', owner: '测试组' }
const extras = Array.from({ length: 35 }, (_, i) => ({
  ...topic, id: 'sample_' + i, name: '接入测试专题与超长名称 ' + i,
}))
const navigation = page.getByRole('navigation', { name: '功能导航' })
const viewNavigation = page.getByRole('navigation', { name: '场景视角' })
const open = name => navigation.getByRole('button', { name, exact: true }).click()
const noHorizontalOverflow = () => page.evaluate(() => (
  document.body.scrollWidth <= innerWidth &&
  [...document.querySelectorAll('.sidebar')].every(el => el.scrollWidth <= el.clientWidth)
))
const requests = []
await page.route('**/api/**', route => {
  const req = route.request()
  const endpoint = new URL(req.url()).pathname
  if (endpoint === '/api/cloud') return route.fulfill({ body: 'null', contentType: 'application/json' })
  if (endpoint === '/api/topics') return route.fulfill({ json: connected ? [topic, ...extras] : [] })
  if (endpoint.startsWith('/api/topics/')) return route.fulfill({ json: {
    revision: 'a', data: { topic_id: endpoint.split('/').pop(), demo: true, epoch: '2026-01-01',
      source: '测试', algorithm: 'test-v1', unit: 'm',
      points: [{ id: 'A', pos: [0, 0, 1], value: 4, abnormal: null }] },
  } })
  requests.push(req.postDataJSON())
  if (endpoint === '/api/query') return route.fulfill({ json: { mode: '本地查询', answer: 'A · 4 m' } })
  if (endpoint === '/api/exports') return route.fulfill({ json: { files: [{ name: 'test.pdf', url: '/api/files/test.pdf' }] } })
  return route.abort()
})
try {
  await page.goto(baseURL)
  // 默认进入「三维展示」：左侧首项、无右侧栏，只有这页出现三个视角。
  await page.getByText('暂无实测点云').waitFor()
  await page.locator('canvas').waitFor()
  assert.equal(await navigation.locator('button').first().getAttribute('aria-label'), '三维展示')
  assert.equal(await navigation.getByRole('button', { name: '三维展示', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.sidebar').count(), 0)
  await viewNavigation.getByRole('button', { name: '全景', exact: true }).waitFor()
  assert.equal(await viewNavigation.getByRole('button').count(), 3)
  await page.waitForTimeout(300)
  for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(600)
    assert.ok(await page.locator('canvas').isVisible())
    assert.ok(await noHorizontalOverflow())
    await page.screenshot({ path: path.join(shotDir, 'presentation-' + width + '.png') })
  }
  for (const name of ['地面', '地下', '全景']) {
    const button = viewNavigation.getByRole('button', { name, exact: true })
    await button.click()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
  }
  await page.getByText('复位视角').click()

  // 无点云时的点云工程仍可进入：保留导入入口，不显示视角按钮。
  await open('点云工程')
  await page.getByText('选择米制井巷点云').waitFor()
  assert.equal(await page.locator('.importer').isVisible(), true)
  assert.equal(await page.locator('.engineering').count(), 0)
  assert.equal(await page.locator('.sidebar').count(), 1)
  assert.equal(await viewNavigation.count(), 0)

  // 其他专题页没有点云视角切换，仍显示专题数据/问答。
  await open('智能问答')
  await page.getByText(/暂无专题接入/).waitFor()
  assert.equal(await viewNavigation.count(), 0)
  assert.equal(await page.getByText('发送').isDisabled(), true)

  connected = true
  await page.getByText('刷新').click()
  await page.getByText(/专题点/).waitFor()
  await open(extras.at(-1).name)
  await page.getByRole('heading', { name: extras.at(-1).name, exact: true }).waitFor()
  assert.equal(await viewNavigation.count(), 0)
  await open('收起导航')
  await open('接口测试')
  await open('展开导航')
  await open('智能问答')
  assert.equal(await page.getByLabel('选择专题').inputValue(), 'check')
  await page.locator('textarea').fill('A')
  await page.getByText('发送').click()
  await page.getByText(/A · 4 m/).waitFor()
  await open('制图与报告')
  await page.getByText('图文报告', { exact: true }).click()
  await page.getByText('test.pdf').waitFor()
  await open('智能问答')
  await page.getByText(/A · 4 m/).waitFor()
  assert.deepEqual(requests, [
    { topic_id: 'check', revision: 'a', text: 'A', use_ai: false },
    { topic_id: 'check', revision: 'a', kind: 'report_map' },
  ])

  // 切回三维展示重新挂载场景，视角按钮和右侧栏状态恢复。
  await open('三维展示')
  await viewNavigation.getByRole('button', { name: '全景', exact: true }).waitFor()
  assert.equal(await page.locator('.sidebar').count(), 0)
  assert.deepEqual([...pageErrors, ...consoleErrors], [])
  console.log('三维展示默认页、视角隔离、无点云导入入口、专题切换、问答与导出检查通过')
} catch (error) {
  await page.screenshot({ path: path.join(shotDir, 'smoke-failed.png') })
  throw error
} finally {
  await browser.close()
}
