import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'

const compile = source => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
function load(name) {
  const module = vm.createContext({ exports: {}, require: () => vue })
  vm.runInContext(compile(readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')), module)
  return module.exports
}
const { createLibraryFeed } = load('library-feed')
const { downloadActions, accountQualities, usableQuality, batchRange, wholeCount, queueInOrder } = load('library-download')
const page = (keys, next, hasMore) => ({ items: keys.map(key => ({ key })), next, hasMore })
const keys = feed => feed.items.value.map(item => item.key).join()

test('pages append once, skip duplicates and stop at the end', async () => {
  const pages = { '': page(['a', 'b'], '2', true), 2: page(['b', 'c'], '3', false) }
  const cursors = []
  const feed = createLibraryFeed(async cursor => { cursors.push(cursor); return pages[cursor] })
  await feed.reset()
  await Promise.all([feed.loadMore(), feed.loadMore()])
  await feed.loadMore()
  assert.equal(keys(feed), 'a,b,c')
  assert.deepEqual(cursors, ['', '2'])
  assert.equal(feed.done.value, true)
})

test('a slow response for an earlier search cannot replace the current one', async () => {
  const waiting = []
  const feed = createLibraryFeed(() => new Promise(resolve => waiting.push(resolve)))
  const old = feed.reset()
  const latest = feed.reset()
  waiting[1](page(['new'], '', false))
  await latest
  waiting[0](page(['old'], '9', true))
  await old
  assert.equal(keys(feed), 'new')
  assert.equal(feed.done.value, true)
})

test('a failure keeps loaded items, is not retried by scrolling, and resumes at the same page', async () => {
  let fail = true
  const cursors = []
  const feed = createLibraryFeed(async cursor => {
    cursors.push(cursor)
    if (!cursor) return page(['a'], '2', true)
    if (fail) throw 'offline'
    return page(['b'], '3', false)
  })
  await feed.reset()
  await feed.loadMore()
  await feed.loadMore()
  assert.equal(feed.error.value, 'offline')
  assert.deepEqual(cursors, ['', '2'])
  fail = false
  await feed.retry()
  assert.equal(keys(feed), 'a,b')
  assert.equal(feed.error.value, '')
})

const app = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
const script = app.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
const ast = ts.createSourceFile('App.ts', script, ts.ScriptTarget.Latest, true)
const names = new Set(['queueEpisode', 'handleQuickDownloadSingle', 'episodeRequest', 'queueLibraryVideo', 'openLibrarySelector', 'openAccount'])
const code = compile(ast.statements.filter(n => ts.isFunctionDeclaration(n) && names.has(n.name.text))
  .map(n => n.getText(ast)).join('\n'))
function harness() {
  const c = vm.createContext({
    exports: {}, requests: [], opened: [], toasts: [], results: [], librarySelection: 0,
    activeTab: vue.ref('account'), accountOpened: vue.ref(false), showLoginModal: vue.ref(false), userInfo: vue.ref(null),
    settings: vue.ref({ defaultQuality: '80', defaultCodec: 'hevc' }),
  })
  c.AddDownloadTasks = async req => { c.requests.push(req); return [{}] }
  c.showDownloadResults = (...args) => c.results.push(args)
  c.showToast = (...args) => c.toasts.push(args)
  c.handleOpenEpisodes = (...args) => c.opened.push(args)
  vm.runInContext(code, c)
  return c
}
const collection = {
  type: 'normal', bvid: 'BVcurrent', aid: 2, title: '当前', collectionTitle: '合集', isCollection: true,
  hasLinkedEpisode: true, defaultPage: 2,
  episodes: [1, 2, 3].map(n => ({ cid: n * 10, bvid: `BV${n}`, aid: n, page: 1 })),
}

test('download queues only the linked video of a collection with the preferred format', async () => {
  const c = harness()
  assert.equal((await c.queueLibraryVideo(collection, 'one', '80')).tasks.length, 1)
  assert.equal(c.requests.length, 1)
  assert.equal(c.requests[0].episodes.join(), '20')
  assert.equal(c.requests[0].bvid, 'BV2')
  assert.equal(c.requests[0].targetQuality, '80')
})

test('download never guesses an episode when none is linked', async () => {
  const c = harness()
  await assert.rejects(c.queueLibraryVideo({ ...collection, hasLinkedEpisode: false }, 'one', '80'))
  assert.equal(c.requests.length, 0)
})

test('the parse page still reports and opens the queue after a single download', async () => {
  const c = harness()
  await c.handleQuickDownloadSingle(collection, collection.episodes[0], 'highest', 'auto')
  assert.equal(c.results[0].length, 1)
  c.AddDownloadTasks = async () => { throw 'offline' }
  await c.handleQuickDownloadSingle(collection, collection.episodes[0], 'highest', 'auto')
  assert.match(c.toasts[0][0], /offline/)
})

test('the selector opens the whole collection under its own version', () => {
  const c = harness()
  c.openLibrarySelector(collection, '80')
  assert.equal(c.opened[0][1], '80')
  assert.equal(c.opened[0][0], collection)
  assert.ok(c.opened[0][3] < 0)
})

const labels = (...args) => downloadActions(...args).map(a => a.count ? `${a.label} ${a.count}` : a.label).join('|')
test('a menu appears only when there is something to decide', () => {
  const one = { type: 'normal', hasLinkedEpisode: true, defaultPage: 1, totalParts: 1, episodes: [{ page: 1, bvid: 'A' }] }
  assert.equal(labels(one), '')
  const parts = { ...one, defaultPage: 2, totalParts: 2, episodes: [{ page: 1, bvid: 'A' }, { page: 2, bvid: 'A' }] }
  assert.equal(labels(parts), '下载第 2 集|下载全部 2 集|选择集数…')
  const season = { ...parts, collectionId: 9, defaultPage: 1, episodes: [{ page: 1, bvid: 'A' }, { page: 1, bvid: 'B' }] }
  assert.equal(labels(season), '下载这个视频|下载整个合集 2|选择视频…')
  assert.equal(labels(season, 3), '下载第 1 集|下载全部 3 集|下载整个合集 2|选择视频…')
  assert.equal(labels({ ...parts, type: 'bangumi' }), '下载这一集|选择集数…')
})

test('a batch downloads what each row says, and whole collections only when asked', () => {
  const range = (item, whole = false) => batchRange({ parts: 1, subtitle: '', collectionId: 0, ...item }, whole)
  assert.equal(range({}, true), 'one')
  assert.equal(range({ parts: 12 }), 'parts')
  assert.equal(range({ parts: 12, subtitle: 'P3 第三集' }), 'one')
  assert.equal(range({ collectionId: 7 }), 'one')
  assert.equal(range({ collectionId: 7 }, true), 'all')
})

test('the total counts each collection once and waits for unknown sizes', () => {
  const items = [{ collectionId: 0 }, { collectionId: 0 }, { collectionId: 7 }, { collectionId: 7 }]
  assert.equal(wholeCount(items, new Map([[7, 348]])), 350)
  assert.equal(wholeCount(items, new Map()), undefined)
})

test('qualities above the account are disabled', () => {
  assert.equal(accountQualities(false).filter(q => q.disabled).length, 4)
  assert.equal(accountQualities(true).filter(q => q.disabled).length, 0)
  assert.equal(accountQualities(false).some(q => q.value === 'highest'), false)
  assert.equal(usableQuality('', false), '80')
  assert.equal(usableQuality('', true), '127')
  assert.equal(usableQuality('64', false), '64')
  assert.equal(usableQuality('120', false), '80') // 会员到期后回到能用的最高一档
})

test('all parts and whole collections are queued in one request', async () => {
  const c = harness()
  const multi = { type: 'normal', bvid: 'M', aid: 1, title: 'm', hasLinkedEpisode: true, defaultPage: 1, episodes: [{ cid: 1, page: 1 }, { cid: 2, page: 2 }] }
  await c.queueLibraryVideo(multi, 'parts', '80')
  assert.equal(c.requests[0].episodes.join(), '1,2')
  assert.equal(c.requests[0].targetQuality, '80')
  const season = { ...multi, collectionId: 7, defaultPage: 2, episodes: [{ cid: 1, bvid: 'A' }, { cid: 5, bvid: 'B' }, { cid: 9, bvid: 'C' }],
    collectionVideos: { A: { bvid: 'A', parts: [{ cid: 1 }] } } }
  c.getCollectionVideoParts = async ep => { if (ep.bvid === 'C') throw Error('gone'); return { bvid: ep.bvid, parts: [{ cid: 5 }, { cid: 6 }] } }
  const whole = await c.queueLibraryVideo(season, 'all', '80')
  assert.equal(c.requests[1].episodes.join(), '1,5,6')
  assert.equal(c.requests[1].nestedVideos.join(), 'A,B')
  assert.equal(whole.skipped, 1)
  await c.queueLibraryVideo(season, 'parts', '80')
  assert.equal(c.requests[2].episodes.join(), '5,6')
})

const list = count => Array.from({ length: count }, (_, i) => ({ key: String(i) }))

test('a batch keeps its order, runs one at a time and reports failures', async () => {
  let running = 0, peak = 0
  const progress = []
  const outcome = await queueInOrder(list(5), async item => {
    peak = Math.max(peak, ++running)
    await new Promise(resolve => setImmediate(resolve))
    running--
    if (item.key === '1') throw Error('deleted')
    return [item.key]
  }, done => progress.push(done), () => false)
  assert.equal(outcome.results.join(), '0,2,3,4')
  assert.equal(outcome.added.join(), '0,2,3,4')
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.aborted, false)
  assert.equal(peak, 1)
  assert.deepEqual(progress, [1, 2, 3, 4, 5])
})

test('a batch ends when stopped or after repeated failures', async () => {
  let calls = 0
  const stopped = await queueInOrder(list(9), async () => { calls++; return [] }, () => {}, () => calls === 2)
  assert.equal(stopped.added.length, 2)
  calls = 0
  const offline = await queueInOrder(list(9), async () => { calls++; throw Error('offline') }, () => {}, () => false)
  assert.equal(calls, 3)
  assert.equal(offline.aborted, true)
})

test('the account card opens the page when signed in and the login window otherwise', () => {
  const c = harness()
  c.activeTab.value = 'parse'
  c.openAccount()
  assert.equal(c.showLoginModal.value, true)
  assert.equal(c.activeTab.value, 'parse')
  c.showLoginModal.value = false
  c.userInfo.value = { isLogin: true }
  c.openAccount()
  assert.equal(c.activeTab.value, 'account')
  assert.equal(c.showLoginModal.value, false)
})
