import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/keyboard.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function setup(count, menu = null) {
  const closed = []
  const overlays = Array.from({ length: count }, (_, i) => ({ getClientRects: () => [1], contains: () => true, click: () => closed.push(i) }))
  const c = vm.createContext({ exports: {}, document: { querySelectorAll: () => overlays, querySelector: () => menu }, Event: class {} })
  vm.runInContext(code, c)
  const press = (extra = {}) => {
    const event = { key: 'Escape', defaultPrevented: false, target: null, stopped: false, ...extra,
      preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true } }
    c.exports.handleGlobalKey(event)
    return event
  }
  return { closed, press }
}

test('escape closes only the top window and goes no further', () => {
  const { closed, press } = setup(2)
  assert.equal(press().stopped, true)
  assert.equal(closed.join(), '1')
})

test('escape is left alone without a window, inside a menu, or while composing text', () => {
  assert.equal(setup(0).press().stopped, false)
  const { closed, press } = setup(1)
  press({ defaultPrevented: true })
  press({ isComposing: true })
  press({ keyCode: 229 })
  assert.equal(closed.length, 0)
})

test('escape clears a search before closing', () => {
  const { closed, press } = setup(1)
  const target = { value: 'abc', matches: () => true, dispatchEvent() {} }
  press({ target })
  assert.equal(target.value, '')
  assert.equal(closed.length, 0)
  press({ target })
  assert.equal(closed.length, 1)
})

test('escape closes an open dropdown before the window behind it', () => {
  let toggled = 0
  const { closed, press } = setup(1, { click: () => toggled++ })
  press()
  assert.equal(toggled, 1)
  assert.equal(closed.length, 0)
})
