// The homepage script's logic against a small stand-in DOM (the real-browser behaviour, scrolling and layout are in
// src/storefront-ui/home.browser.spec.mjs). Run by `node --test build/*.test.mjs`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../../dodumodu_site/shared/scripts/home.js', import.meta.url), 'utf8')

function setup() {
  const listeners = new Map()
  const scheduled = new Map()
  let nextTimer = 1
  let pageYOffset = 0
  const scrollCalls = []
  const node = (textContent = '') => ({
    textContent, hidden: false, attributes: {}, listeners: {}, value: '',
    addEventListener(name, callback) { this.listeners[name] = callback },
    setAttribute(name, value) { this.attributes[name] = value },
    getAttribute(name) { return this.attributes[name] ?? null },
    hasAttribute(name) { return name in this.attributes },
    removeAttribute(name) { delete this.attributes[name] },
    classList: { set: new Set(), add(c) { this.set.add(c) }, remove(c) { this.set.delete(c) }, contains(c) { return this.set.has(c) } },
  })
  const header = node(); header.offsetHeight = 120; header.contains = () => false
  const hero = node()
  const menu = node()
  const search = node()
  const button = node()
  const status = node()
  const empty = node(); empty.hidden = true
  const emptyText = node()
  const products = [node('Radiance Glow Serum ₦15,000'), node('Daily Toner ₦12,000'), node('Night Repair Cream ₦9,000')]
  let heroHeight = 800
  const head = { getBoundingClientRect: () => ({ top: 172 + (hero.hidden ? 0 : heroHeight) - pageYOffset }) }
  const section = node(); section.querySelector = () => head; section.getBoundingClientRect = head.getBoundingClientRect
  const clearButton = node()
  const list = { querySelectorAll: () => products }
  const nodes = {
    '[data-home-header]': header, '[data-home-hero]': hero, '.hd-menu': menu, '[data-home-search]': search,
    '[data-home-search-submit]': button, '[data-home-search-status]': status, '[data-home-products]': list,
    '[data-home-empty]': empty, '[data-home-empty-text]': emptyText,
  }
  const rootClasses = node()
  const document = {
    querySelector: (s) => nodes[s] ?? null,
    querySelectorAll: (s) => (s === '[data-home-clear]' ? [clearButton] : []),
    getElementById: (id) => (id === 'products' ? section : null),
    documentElement: rootClasses,
    addEventListener() {},
  }
  const window = {
    get pageYOffset() { return pageYOffset },
    innerWidth: 390, innerHeight: 844,
    scrollTo(x, y) { pageYOffset = y; scrollCalls.push(y) },
    addEventListener(name, callback) { listeners.set(name, callback) },
    getComputedStyle: () => ({ paddingLeft: '0' }),
    setTimeout(callback, delay) { const id = nextTimer++; scheduled.set(id, { callback, delay }); return id },
    clearTimeout(id) { scheduled.delete(id) },
  }
  vm.runInNewContext(source, { document, window, requestAnimationFrame: (callback) => callback(), Date })
  return {
    header, hero, menu, search, button, status, empty, emptyText, products, section, clearButton, scheduled, scrollCalls, listeners,
    runLatestTimer() { const [id, timer] = [...scheduled.entries()].pop(); scheduled.delete(id); timer.callback(); return timer.delay },
    get y() { return pageYOffset },
    get headTop() { return head.getBoundingClientRect().top },
  }
}

test('typing is debounced; every word must match; the status and counts follow', () => {
  const page = setup()
  page.search.value = 'glow'
  page.search.listeners.input()
  assert.deepEqual(page.products.map((p) => p.hidden), [false, false, false], 'typing does not filter synchronously')
  page.search.value = 'serum glow'
  page.search.listeners.input()
  assert.equal(page.scheduled.size, 1, 'a new keystroke replaces the pending timer')
  assert.equal(page.runLatestTimer(), 180)
  assert.deepEqual(page.products.map((p) => p.hidden), [false, true, true])
  assert.equal(page.status.textContent, '1 result')
  assert.equal(page.empty.hidden, true)
  page.search.value = 'repair CREAM'
  page.search.listeners.input(); page.runLatestTimer()
  assert.deepEqual(page.products.map((p) => p.hidden), [true, true, false], 'case is ignored')
})

test('search hides the hero only after the products are scrolled into view, and nothing visible moves when it goes', () => {
  const page = setup()
  assert.equal(page.hero.hidden, false)
  const before = page.headTop
  page.search.value = 'toner'
  page.search.listeners.input(); page.runLatestTimer()
  assert.equal(page.hero.hidden, true, 'hero is gone once the scroll has settled')
  const target = 172 + 800 - 120 - 12 // where the heading sits just under the header while the hero still existed
  assert.ok(page.scrollCalls.includes(target), 'smooth scroll to the products: ' + page.scrollCalls)
  assert.ok(Math.abs(page.headTop - (120 + 12)) <= 1, 'the heading rests just under the header: ' + page.headTop)
  assert.ok(before > page.headTop)
  // clearing: the hero returns above, the heading does not move
  const rest = page.headTop
  page.search.value = ''
  page.search.listeners.input(); page.runLatestTimer()
  assert.equal(page.hero.hidden, false)
  assert.equal(page.headTop, rest, 'the products stayed exactly where they were')
  assert.deepEqual(page.products.map((p) => p.hidden), [false, false, false])
  assert.equal(page.status.textContent, '')
})

test('no match shows the not-found block with the typed words, and clearing hides it again', () => {
  const page = setup()
  page.search.value = 'zzz'
  page.search.listeners.input(); page.runLatestTimer()
  assert.equal(page.status.textContent, 'No results')
  assert.equal(page.empty.hidden, false)
  assert.match(page.emptyText.textContent, /zzz/)
  page.clearButton.listeners.click()
  assert.equal(page.search.value, '')
  assert.equal(page.empty.hidden, true)
  assert.equal(page.hero.hidden, false)
})

test('Enter and the search button run at once; Escape clears; the header has no pinned/unpinned state to flicker', () => {
  const page = setup()
  page.search.value = 'serum'
  page.search.listeners.keydown({ key: 'Enter' })
  assert.deepEqual(page.products.map((p) => p.hidden), [false, true, true])
  page.search.value = 'toner'
  page.button.listeners.click()
  assert.deepEqual(page.products.map((p) => p.hidden), [true, false, true])
  page.search.listeners.keydown({ key: 'Escape' })
  assert.equal(page.search.value, '')
  assert.equal(page.header.getAttribute('data-sticky'), null)
  assert.equal(page.header.getAttribute('data-menu-ready'), 'true')
  page.menu.listeners.click()
  assert.equal(page.header.getAttribute('data-menu-open'), 'true')
  page.menu.listeners.click()
  assert.equal(page.header.getAttribute('data-menu-open'), 'false')
})
