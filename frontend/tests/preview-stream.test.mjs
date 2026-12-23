import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/utils/preview-stream.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText
const { parseSegments, nextSegment, playableTrack, firstResponse, removable } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

function sidx(version, prefix) {
  const wide = version ? 8 : 4
  const size = 12 + 8 + wide * 2 + 4 + 12 * 2
  const view = new DataView(new ArrayBuffer(prefix + size))
  view.setUint32(prefix, size)
  view.setUint32(prefix + 4, 0x73696478)
  view.setUint8(prefix + 8, version)
  view.setUint32(prefix + 16, 1000)
  let at = prefix + 20 + (version ? 4 : 0)
  view.setUint32(at, 500) // 第一段从 0.5 秒开始
  at += 4 + wide
  view.setUint16(at + 2, 2)
  at += 4
  for (const [bytes, duration] of [[100, 5000], [50, 4000]]) {
    view.setUint32(at, bytes)
    view.setUint32(at + 4, duration)
    view.setUint32(at + 8, 0x90000000)
    at += 12
  }
  return { data: view.buffer, end: prefix + size }
}

test('the index gives each segment its time and byte range', () => {
  for (const version of [0, 1]) {
    const { data, end } = sidx(version, 30)
    assert.deepEqual(parseSegments(data, 30), [
      { start: 0.5, end: 5.5, from: end, to: end + 99 },
      { start: 5.5, end: 9.5, from: end + 100, to: end + 149 },
    ])
  }
  assert.throws(() => parseSegments(new ArrayBuffer(60), 0))
})

test('reading continues after what is buffered, or from the new position', () => {
  const segments = Array.from({ length: 10 }, (_, i) => ({ start: i * 5, end: i * 5 + 5, from: 0, to: 0 }))
  assert.equal(nextSegment(segments, [], 0), 0)
  assert.equal(nextSegment(segments, [[0, 14.98]], 3), 3)
  assert.equal(nextSegment(segments, [[0, 15]], 32), 6)
  assert.equal(nextSegment(segments, [[0, 10], [30, 50]], 2), 2)
  assert.equal(nextSegment(segments, [[30, 50]], 35), 10)
})

test('H.264 is preferred and unsupported codecs are left out', () => {
  const tracks = ['av01.0', 'hvc1.1', 'avc1.64'].map(codecs => ({ urls: [], mime: 'video/mp4', codecs, index: '' }))
  assert.equal(playableTrack(tracks, () => true).codecs, 'avc1.64')
  assert.equal(playableTrack(tracks, type => !type.includes('avc')).codecs, 'hvc1.1')
  assert.equal(playableTrack(tracks, () => false), undefined)
})

test('a silent address is overtaken by the next one, and a failing one is skipped at once', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const cancelled = []
  globalThis.fetch = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { cancelled.push(url); reject(new Error('aborted')) })
    if (url === 'ok') resolve({ status: 206 })
    if (url === 'denied') resolve({ status: 403 })
  })
  const signal = new AbortController().signal
  assert.equal((await firstResponse(['silent', 'ok'], 0, 1, signal, 20)).url, 'ok')
  assert.deepEqual(cancelled, ['silent'])
  const begun = Date.now()
  assert.equal((await firstResponse(['denied', 'ok'], 0, 1, signal, 5000)).url, 'ok')
  assert.ok(Date.now() - begun < 1000)
  await assert.rejects(firstResponse(['denied', 'denied'], 0, 1, signal, 20), /403/)
  const stop = new AbortController()
  const waiting = firstResponse(['silent'], 0, 1, stop.signal, 20)
  stop.abort()
  await assert.rejects(waiting)
})

test('a full buffer gives up unrelated parts first, then what was just played', () => {
  const segments = Array.from({ length: 10 }, (_, i) => ({ start: i * 10, end: i * 10 + 10, from: 0, to: 0 }))
  assert.deepEqual(removable(segments, [[0, 20], [60, 80]], 70), [0, 20])
  assert.deepEqual(removable(segments, [[10, 20], [60, 80]], 12), [60, 80])
  assert.deepEqual(removable(segments, [[10, 40]], 34), [10, 30]) // 正在播放的这一段完整保留
  assert.equal(removable(segments, [[10, 40]], 18), undefined)
})
