import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../../dodumodu_site/shared/scripts/home.js', import.meta.url), 'utf8')

function setup() {
  const listeners = new Map()
  const scheduled = new Map()
  let nextTimer = 1
  let scrolled = 0
  let sectionTop = 1000
  const node = (textContent = '') => ({
    textContent,
    hidden: false,
    attributes: {},
    addEventListener(name, callback) { this.listeners[name] = callback },
    listeners: {},
    setAttribute(name, value) { this.attributes[name] = value },
    getAttribute(name) { return this.attributes[name] ?? null },
    removeAttribute(name) { delete this.attributes[name] },
  })
  const header = node()
  header.offsetHeight = 90
  const hero = node()
  const menu = node()
  const search = node()
  search.value = ''
  const button = node()
  const status = node()
  const products = [
    node('Radiance Glow Serum ₦15,000'),
    node('Daily Toner ₦12,000'),
  ]
  const list = { querySelectorAll: () => products }
  const section = {
    getBoundingClientRect() { return { top: sectionTop } },
    scrollIntoView() {
      scrolled += 1
      sectionTop = 102
      listeners.get('scroll')?.()
    },
  }
  const nodes = {
    '[data-home-header]': header,
    '[data-home-hero]': hero,
    '.hd-menu': menu,
    '[data-home-search]': search,
    '[data-home-search-submit]': button,
    '[data-home-search-status]': status,
    '[data-home-products]': list,
    '[data-reviews-track]': null,
    '[data-reviews-prev]': null,
    '[data-reviews-next]': null,
  }
  const document = {
    querySelector(selector) { return nodes[selector] ?? null },
    getElementById(id) { return id === 'products' ? section : null },
    documentElement: { scrollTop: 0 },
  }
  const window = {
    pageYOffset: 0,
    innerWidth: 390,
    innerHeight: 844,
    addEventListener(name, callback) { listeners.set(name, callback) },
    setTimeout(callback, delay) {
      const id = nextTimer++
      scheduled.set(id, { callback, delay })
      return id
    },
    clearTimeout(id) { scheduled.delete(id) },
  }
  vm.runInNewContext(source, { document, window, requestAnimationFrame: (callback) => callback() })
  return {
    header, hero, menu, search, button, status, products, listeners, scheduled,
    runLatestTimer() {
      const [id, timer] = [...scheduled.entries()].pop()
      assert.ok(timer, 'a debounced search was scheduled')
      scheduled.delete(id)
      timer.callback()
      return timer.delay
    },
    setSectionTop(top) {
      sectionTop = top
      listeners.get('scroll')?.()
    },
    get scrolled() { return scrolled },
  }
}

test('homepage search debounces typing, filters matches and restores results when cleared', () => {
  const page = setup()
  page.search.value = 'glow'
  page.search.listeners.input()
  assert.deepEqual(page.products.map((item) => item.hidden), [false, false], 'typing does not filter synchronously')
  page.search.value = 'toner'
  page.search.listeners.input()
  assert.equal(page.scheduled.size, 1, 'a new keystroke replaces the pending timer')
  assert.equal(page.runLatestTimer(), 180, 'typing uses a short debounce')
  assert.deepEqual(page.products.map((item) => item.hidden), [true, false])
  assert.equal(page.status.textContent, '1 product found')
  assert.equal(page.hero.getAttribute('aria-hidden'), 'true')
  assert.equal(page.hero.getAttribute('inert'), '')
  assert.equal(page.scrolled, 1, 'live results navigate to the products section')
  assert.equal(page.header.getAttribute('data-sticky'), 'true', 'the header pins at the products section')

  page.search.value = 'not in the catalogue'
  page.search.listeners.input()
  page.runLatestTimer()
  assert.deepEqual(page.products.map((item) => item.hidden), [true, true])
  assert.equal(page.status.textContent, 'No products found. Try again.')
  assert.equal(page.hero.getAttribute('aria-hidden'), 'true')

  page.search.value = ''
  page.search.listeners.input()
  page.runLatestTimer()
  assert.deepEqual(page.products.map((item) => item.hidden), [false, false])
  assert.equal(page.status.textContent, '')
  assert.equal(page.hero.getAttribute('aria-hidden'), null)
})

test('mobile menu and explicit search action work without a form submit or network request', () => {
  const page = setup()
  assert.equal(page.menu.hidden, false)
  page.menu.listeners.click()
  assert.equal(page.menu.getAttribute('aria-expanded'), 'true')
  assert.equal(page.header.getAttribute('data-menu-open'), 'true')

  page.search.value = 'serum'
  page.search.listeners.input()
  page.search.listeners.keydown({ key: 'Enter' })
  assert.deepEqual(page.products.map((item) => item.hidden), [false, true])
  assert.equal(page.scrolled, 1)

  page.search.value = 'toner'
  page.button.listeners.click()
  assert.deepEqual(page.products.map((item) => item.hidden), [true, false])
  assert.equal(page.scrolled, 2)
})

test('homepage header leaves normal flow above products and unpins on the reverse scroll', () => {
  const page = setup()
  assert.equal(page.header.getAttribute('data-sticky'), null)
  page.setSectionTop(319)
  assert.equal(page.header.getAttribute('data-sticky'), 'true')
  page.setSectionTop(321)
  assert.equal(page.header.getAttribute('data-sticky'), null)
})
