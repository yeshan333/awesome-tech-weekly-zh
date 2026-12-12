#!/usr/bin/env node
/**
 * 生成后自检:在真实浏览器里验证 site/index.html 的滚动 / 筛选 / 滑动等交互。
 *
 * 用法:  node scripts/verify_site.mjs [--dir site]
 * 退出码:0 = 全部通过;1 = 有失败项(失败清单打印在 stdout,勿部署)。
 *
 * 页面必须带 data-test 钩子，移动端分类通过原生下拉框操作。
 * 缺钩子直接判 FAIL —— 自检不做「猜选择器」的启发式匹配。
 */
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'
import { execSync } from 'node:child_process'

const require = createRequire(import.meta.url)

function loadPlaywright() {
  const candidates = ['playwright']
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim()
    candidates.push(join(root, '@playwright/cli/node_modules/playwright'))
    candidates.push(join(root, 'playwright'))
  } catch {}
  for (const c of candidates) {
    try { return require(c) } catch {}
  }
  throw new Error('找不到 playwright。装一个:npm i -g @playwright/cli')
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.xml': 'application/rss+xml' }

function serve(dir) {
  const server = createServer(async (req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0])
    const file = resolve(dir, '.' + (rel === '/' ? '/index.html' : rel))
    if (!file.startsWith(resolve(dir))) { res.writeHead(403).end(); return }
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(body)
    } catch {
      res.writeHead(404).end('not found')
    }
  })
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })))
}

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`) }
/** 一组检查抛异常(点不动、元素被遮挡、超时)时记为 FAIL 继续跑,不让整轮自检崩掉。 */
const guard = async (label, fn) => { try { await fn() } catch (e) { check(`${label} 执行中断`, false, String(e.message ?? e).split('\n')[0]) } }
const sel = k => `[data-test="${k}"]`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const activeIndex = page => page.$$eval(sel('featured-card'), els => els.findIndex(e => e.dataset.active === 'true'))
const visibleCards = page => page.$$eval(sel('feed-card'), els => els.filter(e => e.offsetParent !== null).length)

/** 用 CDP 发真实触摸事件 —— Playwright 的 touchscreen 只有 tap,做不了滑动。 */
async function drag(page, x0, y0, dx, dy, steps = 10, { beforeRelease, cancel = false } = {}) {
  const cdp = await page.context().newCDPSession(page)
  const pt = (x, y) => ({ x, y, radiusX: 8, radiusY: 8, force: 1, id: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(x0, y0)] })
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(x0 + (dx * i) / steps, y0 + (dy * i) / steps)] })
    await sleep(16)
  }
  if (beforeRelease) await beforeRelease()
  await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
  await cdp.detach()
  await sleep(700)
}
/** 横向滑动(切轮播)。 */
const swipe = (page, box, dx) => drag(page, box.x + box.width / 2, box.y + box.height / 2, dx, 0, 6)
/** 纵向滑动(滚页面),driftX 模拟真实手指的横向漂移。 */
const dragY = (page, x, y, dy, driftX = 0) => drag(page, x, y, driftX, dy, 12)

async function checkHooks(page) {
  const need = ['hero', 'featured', 'featured-card', 'nav', 'nav-item', 'feed-card', 'back-to-top', 'theme-toggle']
  const counts = await page.evaluate(ks => Object.fromEntries(ks.map(k => [k, document.querySelectorAll(`[data-test="${k}"]`).length])), need)
  const missing = need.filter(k => counts[k] === 0)
  check('data-test 钩子齐全', missing.length === 0, missing.length ? `缺少:${missing.join(', ')}` : JSON.stringify(counts))
  return missing.length === 0
}

async function checkFirstScreen(page) {
  const heroH = await page.$eval(sel('hero'), e => e.getBoundingClientRect().height).catch(() => -1)
  check('hero 不独占首屏(< 视口 65%)', heroH > 0 && heroH < 900 * 0.65, `hero 高 ${Math.round(heroH)}px`)
  const cardTop = await page.$eval(sel('featured-card'), e => e.getBoundingClientRect().top).catch(() => 1e9)
  check('首屏可见精选卡片', cardTop < 900, `首卡 top=${Math.round(cardTop)}px`)
}

async function checkScroll(page, label, { touch = false } = {}) {
  const scrollable = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 200)
  check(`${label} 页面可上下滚动`, scrollable)

  /* 真实输入滚动。programmatic scrollTo 永远能滚,测不出「手势/滚轮被 preventDefault 吃掉」
     或 touch-action 设错 —— 而首屏最容易挡住手势的正是轮播区,所以特意在它上面试。 */
  const stage = await page.$(sel('featured'))
  if (stage) {
    const b = await stage.boundingBox()
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2
    const pans = touch ? [[0, -300], [25, -300], [105, -300], [-100, -120]] : [[0, -300]]
    for (const [drift, dy] of pans) {
      await page.evaluate(() => scrollTo(0, 0)); await sleep(450)
      const slide = await activeIndex(page)
      if (touch) await dragY(page, cx, cy, dy, drift)
      else { await page.mouse.move(cx, cy); await page.mouse.wheel(0, 500); await sleep(600) }
      const y = await page.evaluate(() => Math.round(scrollY))
      const how = touch ? `触摸纵滑 ${-dy}px (横向漂移 ${drift}px)` : '鼠标滚轮'
      check(`${label} 轮播区上${how}能滚动页面且不换刊`, y > 80 && await activeIndex(page) === slide, `scrollY=${y}`)
    }
  }

  await page.evaluate(() => scrollTo(0, 1500))
  await sleep(400)
  const nav = await page.$eval(sel('nav'), e => {
    const r = e.getBoundingClientRect()
    return { top: r.top, h: r.height, sticky: ['sticky', 'fixed'].includes(getComputedStyle(e).position) }
  })
  check(`${label} 分类导航滚动后吸顶可见`, nav.sticky && nav.top <= 4 && nav.h > 0, `position sticky/fixed=${nav.sticky}, top=${Math.round(nav.top)}`)

  const btn = await page.$(sel('back-to-top'))
  check(`${label} 回到顶部按钮滚动后出现`, await btn.isVisible())
  const size = await btn.boundingBox()
  check(`${label} 回到顶部按钮 ≥44px`, size.width >= 40 && size.height >= 40, `${Math.round(size.width)}x${Math.round(size.height)}`)
  await btn.click()
  await sleep(900)
  check(`${label} 点击后回到页顶`, (await page.evaluate(() => scrollY)) < 60)

  await page.evaluate(() => scrollTo(0, 0))
  await sleep(300)
  const hiddenAtTop = await page.$eval(sel('back-to-top'), e => {
    const s = getComputedStyle(e)
    return s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) < 0.1
  })
  check(`${label} 回到顶部按钮在页顶隐藏`, hiddenAtTop)
}

async function checkFilter(page) {
  await page.evaluate(() => scrollTo(0, 0))
  const total = await visibleCards(page)
  const cats = await page.$$eval(sel('nav-item'), els => els.map(e => e.dataset.category ?? ''))
  check('导航含「全部」项', cats.includes('all'), `分类:${cats.join('|')}`)
  const target = cats.find(c => c && c !== 'all')
  if (!target) return check('分类筛选生效', false, '没有可点的非「全部」分类')

  const chooseCategory = async category => {
    if (await page.locator('#categorySelect').isVisible()) await page.selectOption('#categorySelect', category)
    else await page.click(`${sel('nav-item')}[data-category="${category}"]`)
  }
  await page.click('.header-actions a[href="#directory"]')
  check('从页首进入目录即可搜索', await page.locator('#searchInput').evaluate(e => {
    const rect = e.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= innerHeight && location.hash === '#directory'
  }))
  await page.evaluate(() => scrollBy(0, innerHeight))
  await chooseCategory(target)
  await sleep(500)
  const filtered = await visibleCards(page)
  check('点击分类只显示该类卡片', filtered > 0 && filtered < total, `${total} → ${filtered}(分类 ${target})`)
  check('在目录下方切换分类后能看到首条结果', await page.locator('.feed-row:visible').first().evaluate(row => {
    const r = row.getBoundingClientRect()
    return r.top >= 0 && r.top < innerHeight && row.contains(document.elementFromPoint(r.x + 20, r.y + 20))
  }))
  const highlighted = await page.$$eval(sel('nav-item'), els => els.filter(e => e.dataset.active === 'true' || e.getAttribute('aria-current')).length)
  check('当前分类高亮', highlighted === 1, `高亮项 ${highlighted} 个`)

  await chooseCategory('all')
  await sleep(500)
  check('点「全部」恢复所有卡片', (await visibleCards(page)) === total, `恢复到 ${await visibleCards(page)}/${total}`)

  await page.fill('#searchInput', 'AIGC')
  check('各分类及移动端下拉框的数量与搜索结果一致', await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.feed-row')].filter(e => e.dataset.search.includes('aigc'))
    const items = [...document.querySelectorAll('.nav-item')]
    const options = document.querySelector('#categorySelect').options
    return rows.length > 0 && items.every((item, i) => {
      const id = item.dataset.category
      const n = rows.filter(row => id === 'all' || row.dataset.category === id).length
      return item.dataset.count === String(n) && options[i].value === id && options[i].text.endsWith(`(${n})`)
    })
  }))
  check('读者搜索 AIGC 时仅显示名称、描述或文章匹配的周刊', await page.$$eval(sel('feed-card'), els => {
    const shown = els.filter(e => e.offsetParent !== null)
    return shown.length > 0 && shown.every(e => e.dataset.search.includes('aigc'))
  }))
  await page.fill('#searchInput', '没有这个周刊-测试')
  check('读者搜索不存在的周刊时看到空结果和恢复入口', (await visibleCards(page)) === 0 && await page.locator('#noResults').isVisible())
  await page.click('#resetFilters')
  check('读者从空结果重置后恢复全部周刊', (await visibleCards(page)) === total)
  await page.click('#recentFilter')
  check('读者开启近 7 天筛选时仅看到该时间范围内发布的文章', await page.$$eval(sel('feed-card'), els => {
    const now = Date.now()
    const expected = els.filter(e => {
      const age = now - Date.parse(e.dataset.published)
      return age >= 0 && age <= 7 * 86400000
    })
    const shown = els.filter(e => e.offsetParent !== null)
    return expected.length === shown.length && shown.every(e => expected.includes(e))
  }))
  await chooseCategory(target)
  await page.fill('#searchInput', 'AIGC')
  check('读者组合分类、搜索和近 7 天筛选时结果同时满足三个条件', await page.$$eval(sel('feed-card'), (els, category) => els.filter(e => e.offsetParent !== null).every(e => e.dataset.category === category && e.dataset.recent === 'true' && e.dataset.search.includes('aigc')), target))
  await page.click('#clearFilters')
  check('读者清除组合筛选后恢复全部周刊及未选中的更新按钮', (await visibleCards(page)) === total && await page.getAttribute('#recentFilter', 'aria-pressed') === 'false')
}

async function checkTouchCarousel(page, box) {
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const track = page.locator('#featuredTrack')
  const centered = index => track.evaluate((e, i) => {
    const rect = e.children[i].getBoundingClientRect()
    return Math.abs(rect.x + rect.width / 2 - innerWidth / 2) <= 1 &&
      e.children[i].dataset.active === 'true' && document.documentElement.scrollWidth === innerWidth
  }, index)
  await page.locator('.carousel-dot').first().tap()
  await sleep(700)
  const peek = await page.locator('.issue').nth(1).boundingBox()
  check('首刊居中并露出相邻封面，页面无横向溢出', await centered(0) && peek.x < box.width - 12)
  // Observe actual, uncancelled article clicks without navigating to external sites.
  await page.evaluate(() => {
    window.articleClicks = []
    window.articleListener = new AbortController()
    document.addEventListener('click', event => {
      const link = event.target.closest('.featured-title')
      if (link && !event.defaultPrevented) {
        window.articleClicks.push(link.href)
        event.preventDefault()
      }
    }, { signal: window.articleListener.signal })
  })
  await drag(page, x, y, -140, 16, 2, {
    beforeRelease: () => track.evaluate(e => {
      const frames = window.releaseFrames = [e.scrollLeft]
      const record = () => {
        frames.push(e.scrollLeft)
        if (frames.length < 40) requestAnimationFrame(record)
      }
      requestAnimationFrame(record)
    })
  })
  const frames = await page.evaluate(() => window.releaseFrames)
  check('手指拖动时封面跟随，松手后向前移动且不回跳',
    Math.abs(frames[0] - 140) <= 2 && frames.some(v => v > 145 && v < 300) &&
    frames.every((v, i) => !i || v >= frames[i - 1] - 1), `松手时 ${frames[0]}px，结束时 ${frames.at(-1)}px`)
  check('快速斜向左滑只前进一刊且页面不纵移', await centered(1) && await page.evaluate(() => scrollY === 0))
  await drag(page, x, y, -23, 3, 6)
  check('小幅拖动回到当前刊', await centered(1))
  await drag(page, x, y, -172, 0, 7, { cancel: true })
  check('横滑中断后回到原刊且可继续操作', await centered(1) &&
    await track.evaluate(e => !e.matches('.is-dragging, .is-settling')))
  await drag(page, x, y, 120, -105, 6)
  check('斜向右滑以横向为主时回到首刊且页面不纵移',
    await centered(0) && await page.evaluate(() => scrollY === 0))
  await page.touchscreen.tap(peek.x + 8, y)
  await sleep(700)
  check('轻点露出的封面只切到该刊，之前的滑动均未误开文章',
    await centered(1) && await page.evaluate(() => window.articleClicks.length === 0))
  const expected = await page.locator('.featured-title').nth(1).evaluate(e => e.href)
  await page.touchscreen.tap(x, y)
  check('轻点当前封面只触发对应的一次文章跳转',
    await page.evaluate(url => window.articleClicks.length === 1 && window.articleClicks[0] === url, expected))
  await page.evaluate(() => window.articleListener.abort())
  await page.locator('.carousel-dot').last().tap()
  await sleep(700)
  const last = await page.locator('.featured-card').count() - 1
  check('点最后一个圆点能跨多刊准确停在末刊',
    await centered(last) && await page.locator('#nextArticle').isDisabled())
}

async function checkCarousel(page, label, { touch = false } = {}) {
  const n = (await page.$$(sel('featured-card'))).length
  if (n < 2) return check(`${label} 轮播卡片 ≥2 张`, false, `只有 ${n} 张`)
  const start = await activeIndex(page)
  check(`${label} 轮播有当前卡(data-active)`, start >= 0, `active index=${start}`)

  const next = await page.$(sel('carousel-next'))
  if (next) {
    await guard(`${label} 右箭头`, async () => {
      await next.click(); await sleep(700)
      check(`${label} 右箭头切换卡片`, (await activeIndex(page)) !== start, `${start} → ${await activeIndex(page)}`)
    })
  } else check(`${label} 提供左右箭头按钮`, false, '缺 carousel-next')

  const dots = await page.$$(sel('carousel-dot'))
  if (dots.length >= 2) {
    await guard(`${label} 圆点`, async () => {
      const before = await activeIndex(page)
      await dots[(before + 2) % dots.length].click(); await sleep(700)
      check(`${label} 圆点指示器可跳转`, (await activeIndex(page)) !== before)
    })
  } else check(`${label} 提供圆点指示器`, false, `dots=${dots.length}`)

  const box = await page.$eval(sel('featured'), e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
  const before = await activeIndex(page)
  if (touch) {
    await swipe(page, box, -Math.min(200, box.width * 0.4))
    await sleep(800)
    check(`${label} 触摸滑动切换卡片`, (await activeIndex(page)) !== before, `${before} → ${await activeIndex(page)}`)
    await checkTouchCarousel(page, box)
  } else {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (let i = 1; i <= 6; i++) { await page.mouse.move(box.x + box.width / 2 - (180 * i) / 6, box.y + box.height / 2); await sleep(16) }
    await page.mouse.up()
    await sleep(800)
    check(`${label} 鼠标拖拽切换卡片`, (await activeIndex(page)) !== before, `${before} → ${await activeIndex(page)}`)
  }

  if (!touch) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const held = await activeIndex(page)
  await sleep(touch ? 4500 : 6500)
  check(`${label} 首屏${touch ? '触摸结束' : '鼠标悬停'}时保持手动切换`, await activeIndex(page) === held)
  const links = await page.locator('.featured-title').evaluateAll(els => els.map(e => e.href))
  await page.click('#listView')
  const fullList = await page.locator('.featured-title').evaluateAll((els, expected) =>
    els.length === expected.length && els.every((e, i) => {
      const rect = e.getBoundingClientRect()
      return e.href === expected[i] && rect.left >= 0 && rect.right <= innerWidth &&
        rect.height > 0 && e.scrollHeight <= e.clientHeight + 1 &&
        (!i || rect.top >= els[i - 1].getBoundingClientRect().bottom)
    }), links)
  check(`${label} 列表按原顺序展开全部标题并隐藏翻页控件`, fullList &&
    await page.getAttribute('#listView', 'aria-pressed') === 'true' &&
    !await page.locator(sel('carousel-next')).isVisible())
  await page.click('#coverView')
  const aligned = await page.locator(sel('featured')).evaluate((track, { index, touch }) => {
    const card = track.children[index].getBoundingClientRect()
    const rect = track.getBoundingClientRect()
    return Math.abs(card.left - rect.left - (touch ? (rect.width - card.width) / 2 : 0)) < 1
  }, { index: held, touch })
  check(`${label} 切回封面后仍从先前那一期开始`, held > 0 && aligned &&
    await activeIndex(page) === held && await page.getAttribute('#coverView', 'aria-pressed') === 'true')
}

async function checkBookPreview(page) {
  const books = page.locator('.feed-row').filter({ has: page.locator('.book-pages li:nth-child(5)') })
  const book = books.first()
  const cover = book.locator('.book-cover')
  const issues = await book.locator('.book-pages a').evaluateAll(links =>
    links.map(link => ({ title: link.textContent, href: link.href })))
  await cover.hover()
  await cover.locator('.preview-page').waitFor()
  const matches = i => cover.evaluate((button, { title, number }) => {
    const paper = button.querySelector('.preview-page')
    return paper?.querySelector('strong').textContent === title &&
      paper.querySelector('small').textContent.startsWith(number) &&
      !document.querySelector('#reader').open
  }, { title: issues[i].title, number: `${i + 1} / 5` })
  check('目录悬停只在当前书上预览首期，不弹出阅读器', await matches(0) &&
    await page.locator('.preview-page').count() === 1)
  await sleep(2800)
  check('第一期留出阅读时间', await matches(0))
  await page.waitForFunction(() => document.querySelectorAll('.preview-page').length === 2)
  const moving = await cover.evaluate(button => {
    const [paper, outgoing] = button.querySelectorAll('.preview-page')
    const animation = outgoing?.getAnimations()[0]
    if (!animation) return false
    animation.pause()
    animation.currentTime = animation.effect.getTiming().duration * 0.65
    const flat = paper.getBoundingClientRect(), turned = outgoing.getBoundingClientRect()
    const flips = Math.abs(turned.left - flat.left) < 1 && turned.width < flat.width * 0.85 &&
      turned.width > 0 && turned.height > flat.height && outgoing.getAttribute('aria-hidden') === 'true'
    animation.play()
    return flips
  })
  check('悬停约四秒后旧纸张沿左侧书脊翻起，露出第二期', moving && await matches(1))
  await sleep(700)
  await cover.click()
  check('点击预览直接打开对应一期，停止自动翻页', await page.locator('#folio').innerText() === '2 / 5' &&
    await page.locator('#pageText a').evaluate(e => e.href) === issues[1].href &&
    await page.locator('.preview-page').count() === 0)
  await page.keyboard.press('Escape')
  await cover.hover()
  await cover.locator('.preview-page').waitFor()
  await page.mouse.move(3, 3)
  await sleep(4200)
  check('移出书本后恢复封面且不再生成书页', await page.locator('.preview-page, .preview-cover').count() === 0)
}

async function checkBook(page, label, touch = false) {
  const book = page.locator('.feed-row').filter({ has: page.locator('.book-pages li:nth-child(5)') }).first()
  const links = await book.locator('.article-link').evaluateAll(items => items.map(a => a.href))
  const cover = book.locator('.book-cover')
  await cover.click()
  const current = async i => await page.locator('#folio').innerText() === `${i + 1} / 5` &&
    await page.locator('#pageText a').evaluate(a => a.href) === links[i]
  try {
    check(`${label} 打开书显示首期且不能向前翻`, new Set(links).size === 5 && await current(0) && await page.isDisabled('#prevPage'))
    // Inspect the rendered sheet mid-turn. Checking only the folio would also
    // pass for an instant text replacement or a fade-in.
    for (const reverse of [false, true]) {
      const turned = await page.locator('#reader').evaluate((reader, { reverse, links }) => {
        reader.querySelector(reverse ? '#prevPage' : '#nextPage').click()
        const sheet = reader.querySelector('.sheet.leaf.moving')
        const turn = sheet?.getAnimations().find(a => a.effect.getKeyframes().some(k => k.transform))
        if (!turn) return false
        turn.pause()
        const duration = turn.effect.getComputedTiming().duration
        const fraction = reader.querySelector('.sheet.inside') ? 0.4 : 0.76
        turn.currentTime = duration * (reverse ? 1 - fraction : fraction)
        const paper = sheet.getBoundingClientRect()
        const base = reader.querySelector('.leaf:not(.sheet)').getBoundingClientRect()
        const correct = sheet.inert && sheet.querySelector('a').href === links[0] &&
          reader.querySelector('#pageText a').href === links[reverse ? 0 : 1] &&
          turn.effect.getTiming().direction === (reverse ? 'reverse' : 'normal') &&
          Math.abs(paper.left - base.left) < 1 && paper.width > 0 &&
          paper.width < base.width * 0.85 && paper.height > base.height
        turn.play()
        return correct
      }, { reverse, links })
      check(`${label} ${reverse ? '向前翻回' : '向后翻动'}时整页围绕书脊旋转`, turned)
      await page.waitForSelector('#reader .sheet', { state: 'detached' })
    }
    if (touch) await swipe(page, await page.locator('#pageText').boundingBox(), -140)
    else await page.keyboard.press('ArrowRight')
    check(`${label} ${touch ? '触摸左滑' : '右方向键'}翻到第二期原文`, await current(1))
    if (!touch) await page.locator('#contents button').nth(3).click()
    else { await page.click('#nextPage'); await page.click('#nextPage') }
    check(`${label} 选中第四期`, await current(3))
    await page.click('#nextPage')
    check(`${label} 最后一页不可继续向后翻`, await current(4) && await page.isDisabled('#nextPage'))
    await page.keyboard.press('ArrowLeft')
    check(`${label} 末页仍能用键盘返回上一期`, await current(3))
  } finally {
    await page.keyboard.press('Escape')
  }
  check(`${label} 合上书后焦点回到原封面`, await cover.evaluate(e => e === document.activeElement))
}

async function checkMisc(page, label) {
  /* 注意:不能只看 `scrollWidth - innerWidth`。移动端若有元素横向溢出,Chrome 会把
     布局视口撑宽(innerWidth 跟着变大),两个数一起变大、差值仍是 0,整页却被缩放显示。
     所以必须拿 innerWidth 和 visualViewport.width 对比,并逐元素找越界者。 */
  const of = await page.evaluate(() => {
    const vw = visualViewport ? visualViewport.width : innerWidth
    const offenders = []
    document.querySelectorAll('*').forEach(e => {
      for (let a = e.parentElement; a; a = a.parentElement) {
        if (['hidden', 'auto', 'scroll', 'clip'].includes(getComputedStyle(a).overflowX)) return // 被祖先裁掉,不算
      }
      const r = e.getBoundingClientRect()
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) offenders.push(`${e.tagName}.${String(e.className).slice(0, 22)}`)
    })
    return { vw, innerW: innerWidth, docSW: document.documentElement.scrollWidth, list: [...new Set(offenders)].slice(0, 5), n: offenders.length }
  })
  check(`${label} 布局视口未被撑宽`, Math.abs(of.innerW - of.vw) <= 1, `innerWidth=${of.innerW} visualViewport=${of.vw}${of.innerW > of.vw + 1 ? ' —— 整页会被缩放显示' : ''}`)
  check(`${label} 无横向溢出`, of.docSW - of.innerW <= 1, `scrollWidth - innerWidth = ${of.docSW - of.innerW}`)
  check(`${label} 无元素横向越界`, of.n === 0, of.n ? `${of.n} 个,例如 ${of.list.join(', ')}` : '')

  const cardClickable = await page.$eval(sel('feed-card'), e => e.tagName === 'A' || !!e.closest('a') || !!e.querySelector('a[data-test="feed-card-link"]'))
  check(`${label} 每份周刊提供可访问的主页链接`, cardClickable)

  const toggle = page.locator(sel('theme-toggle'))
  const themeBefore = await page.evaluate(() => document.documentElement.className + document.documentElement.dataset.theme)
  await toggle.click(); await sleep(500)
  const themeAfter = await page.evaluate(() => document.documentElement.className + document.documentElement.dataset.theme)
  check(`${label} 明暗切换按钮生效`, themeBefore !== themeAfter)
  check(`${label} 主题写入 localStorage`, await page.evaluate(() => Object.keys(localStorage).length > 0))
  await page.reload()
  check(`${label} 读者刷新页面后保留选择的主题`, themeAfter === await page.evaluate(() => document.documentElement.className + document.documentElement.dataset.theme))
  await toggle.click(); await sleep(300)
}

async function checkFallbacks(browser, url, total) {
  const offline = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } })
  const plain = await offline.newPage()
  await plain.goto(url)
  check('浏览器禁用 JavaScript 时仍显示全部周刊和分类链接', (await visibleCards(plain)) === total && await plain.locator('.nav-item').first().isVisible())
  check('浏览器禁用 JavaScript 时不显示无法使用的搜索控件', !(await plain.locator('#searchInput').isVisible()))
  check('RSS 订阅地址返回可读取的 RSS 文档', (await (await plain.request.get(new URL('feed.xml', url).href)).text()).includes('<rss version="2.0">'))
  await offline.close()

  const resilient = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })
  await resilient.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage blocked', 'SecurityError') } })
  })
  const page = await resilient.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(url)
  await page.click('#themeToggle')
  await page.fill('#searchInput', 'Python')
  check('浏览器拒绝本地存储时主题切换和搜索仍可使用', errors.length === 0 && (await visibleCards(page)) > 0 && await page.getAttribute('html', 'data-theme') === 'dark')
  await page.click('#clearFilters')
  await page.locator('.feed-row').filter({ has: page.locator('.book-pages li:nth-child(2)') }).first().locator('.book-cover').click()
  await page.click('#nextPage')
  check('减少动态效果时翻页立即完成且没有残留纸张', await page.locator('#reader').evaluate(reader =>
    reader.querySelector('#folio').textContent.startsWith('2 /') && !reader.querySelector('.sheet') &&
    reader.getAnimations({ subtree: true }).length === 0))
  await page.keyboard.press('Escape')
  await page.click('#nextArticle')
  await sleep(100)
  check('读者启用减少动态效果时仍可立即切换文章', (await activeIndex(page)) === 1)
  await page.locator('.book-cover').first().hover()
  await sleep(1100)
  check('减少动态效果时目录书本保持封面', await page.locator('.preview-page, .preview-cover').count() === 0)
  await resilient.close()
}

async function checkImages(browser, url) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(url)
    await page.locator('.featured-image').evaluateAll(images => images.forEach(image => image.loading = 'eager'))
    await page.waitForFunction(() => [...document.querySelectorAll('.featured-image')].every(image => image.complete && image.naturalWidth > 0))
    const originals = await page.locator('.featured-image[src^="covers/"]').count()
    check('最新文章的全部图片可解码并正常显示', true, `${originals} 张使用缓存的原文配图`)
    await page.route('**/covers/broken.png', route => route.fulfill({ contentType: 'image/png', body: 'invalid image' }))
    await page.reload()
    // Trigger a failure even on an offline build that has no cached article images.
    await page.locator('.featured-image').first().evaluate(image => {
      image.srcset = 'covers/broken.png 1x, covers/broken.png 2x'
      image.src = 'covers/broken.png'
    })
    await page.waitForFunction(() => {
      const image = document.querySelector('.featured-image')
      return image.getAttribute('src').startsWith('images/') && image.complete && image.naturalWidth > 0
    })
    check('原文图片无法解码时自动显示本地主题插画', true)
  } finally {
    await context.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  const dir = resolve(args.includes('--dir') ? args[args.indexOf('--dir') + 1] : 'site')
  const screenshots = resolve('.taste-skill')
  await mkdir(screenshots, { recursive: true })
  const { server, port } = await serve(dir)
  const url = `http://127.0.0.1:${port}/index.html`
  const { chromium } = loadPlaywright()
  const browser = await chromium.launch()
  const errors = []

  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await desktop.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(url, { waitUntil: 'load' })
    await sleep(800)

    if (await checkHooks(page)) {
      await guard('桌面 首屏', () => checkFirstScreen(page))
      await guard('桌面 轮播分页', async () => {
        // At odd viewport widths the centered track starts on a half pixel.
        await page.setViewportSize({ width: 1441, height: 900 })
        await page.reload()
        await page.waitForSelector(sel('carousel-dot'))
        const n = await page.locator(sel('featured-card')).count()
        const shown = Math.min(n, 3)
        const range = await page.locator('#articlePosition').innerText()
        const dots = await page.locator(sel('carousel-dot')).count()
        check('奇数宽度下三栏轮播的页码和停靠点数量准确', range === `1–${shown} / ${n}` && dots === n - shown + 1, `${range}, ${dots} 个停靠点`)
        await page.setViewportSize({ width: 1440, height: 900 })
      })
      await guard('桌面 轮播', () => checkCarousel(page, '桌面'))
      await guard('桌面 筛选', () => checkFilter(page))
      await guard('桌面 目录悬停翻页', () => checkBookPreview(page))
      await guard('桌面 翻书', () => checkBook(page, '桌面'))
      await guard('桌面 滚动', () => checkScroll(page, '桌面'))
      await guard('桌面 其它', () => checkMisc(page, '桌面'))
      await page.screenshot({ path: join(screenshots, 'weekly-verify-desktop.png'), fullPage: false })

      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
      const m = await mobileCtx.newPage()
      m.setDefaultTimeout(8000)
      m.on('pageerror', e => errors.push(String(e)))
      await m.goto(url, { waitUntil: 'load' })
      await sleep(800)
      await guard('移动端 轮播', () => checkCarousel(m, '移动端', { touch: true }))
      await guard('移动端 筛选', () => checkFilter(m))
      await guard('移动端 翻书', () => checkBook(m, '移动端', true))
      await guard('移动端 滚动', () => checkScroll(m, '移动端', { touch: true }))
      await guard('移动端 其它', () => checkMisc(m, '移动端'))
      await m.screenshot({ path: join(screenshots, 'weekly-verify-mobile.png'), fullPage: false })
    }
    check('无 JS 报错', errors.length === 0, errors.slice(0, 3).join(' | '))
    await guard('无脚本、受限存储和减少动态效果', async () => checkFallbacks(browser, url, await page.locator(sel('feed-card')).count()))
    await guard('文章配图与加载失败恢复', () => checkImages(browser, url))
  } finally {
    await browser.close()
    server.close()
  }

  const failed = results.filter(r => !r.ok)
  console.log(`\n=== ${results.length - failed.length}/${results.length} 通过 · 截图 ${screenshots}/weekly-verify-{desktop,mobile}.png ===`)
  if (failed.length) {
    console.log('未通过:\n' + failed.map(f => `  - ${f.name}${f.detail ? ` (${f.detail})` : ''}`).join('\n'))
    process.exit(1)
  }
}

main().catch(e => { console.error('自检脚本自身出错:', e); process.exit(2) })
