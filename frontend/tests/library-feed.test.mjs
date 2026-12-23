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
  const module = vm.createContext({ exports: {}, require: () => vue, setTimeout, clearTimeout })
  vm.runInContext(compile(readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8')), module)
  return module.exports
}
const { createLibraryFeed } = load('library-feed')
const { downloadActions, accountQualities, usableQuality, batchRange, wholeCount, queueInOrder, groupTasks, libraryStatus, withTimeout } = load('library-download')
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
const names = new Set(['queueEpisode', 'handleQuickDownloadSingle', 'episodeRequest', 'queueLibraryVideo', 'openLibrarySelector', 'handleTabChange', 'cancelLibraryTasks'])
const code = compile(ast.statements.filter(n => ts.isFunctionDeclaration(n) && names.has(n.name.text))
  .map(n => n.getText(ast)).join('\n'))
function harness() {
  const c = vm.createContext({
    exports: {}, requests: [], opened: [], toasts: [], results: [], librarySelection: 0,
    tasks: vue.ref([]), deleted: [], activeEpisodeVideo: vue.ref(''), activeTab: vue.ref('account'), accountOpened: vue.ref(false), showLoginModal: vue.ref(false), userInfo: vue.ref(null), userInfoLoading: vue.ref(false), userInfoError: vue.ref(false), unreadCompletedCount: vue.ref(0), refreshed: 0,
    settings: vue.ref({ defaultQuality: '80', defaultCodec: 'hevc' }),
  })
  c.AddDownloadTasks = async req => { c.requests.push(req); return [{}] }
  c.showDownloadResults = (...args) => c.results.push(args)
  c.DeleteTask = async (id, file) => { c.deleted.push(id + (file ? '!' : '')) }
  c.onBatchDeleteTasks = async ids => { for (const id of ids) await c.DeleteTask(id, false) }
  c.refreshUserInfo = () => c.refreshed++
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
  // 只收录一个视频的合集按普通多集视频处理
  const lone = { ...one, collectionId: 9, collectionVideos: { A: { parts: [{}, {}] } } }
  assert.equal(labels(lone, 2), '下载第 1 集|下载全部 2 集|选择集数…')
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
  assert.equal(accountQualities(false, false).filter(q => !q.disabled).map(q => q.value).join(), '32')
  assert.equal(accountQualities(false, false).find(q => q.value === '80').badge, '需登录')
  assert.equal(usableQuality('80', false, false), '32')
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
  const settled = []
  const outcome = await queueInOrder(list(5), async item => {
    peak = Math.max(peak, ++running)
    await new Promise(resolve => setImmediate(resolve))
    running--
    if (item.key === '1') throw Error('deleted')
    return [item.key]
  }, (item, error) => settled.push(item.key + (error ? '!' : '')), () => false)
  assert.equal(outcome.results.join(), '0,2,3,4')
  assert.equal(outcome.added.join(), '0,2,3,4')
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.aborted, false)
  assert.equal(peak, 1)
  assert.equal(settled.join(), '0,1!,2,3,4')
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

test('each row shows the state of its own download tasks', () => {
  const item = { url: 'https://www.bilibili.com/video/BV1a?p=1', parts: 1, subtitle: '' }
  const task = (status, extra = {}) => ({ bvid: 'BV1a', epid: 0, cid: 1, status, progress: 0, outputPath: '/a', ...extra })
  const label = (tasks, row = {}, exists = () => true) => libraryStatus({ ...item, ...row }, groupTasks(tasks), exists)?.label
  assert.equal(label([]), undefined)
  assert.equal(label([task('completed', { bvid: 'BV1ab' })]), undefined)
  assert.equal(label([task('queued')]), '排队中')
  assert.equal(label([task('downloading', { progress: 42.6 })]), '下载中 42%')
  assert.equal(label([task('error')]), '下载失败')
  assert.equal(label([task('cancelled')]), undefined)
  assert.equal(label([task('completed')]), '已下载')
  assert.equal(label([task('completed')], {}, () => false), undefined)
  const two = [task('completed', { partPage: 1 }), task('downloading', { cid: 2, partPage: 2, progress: 20 })]
  assert.equal(label(two, { parts: 3 }), '下载中 60%')
  assert.equal(label(two.slice(0, 1), { parts: 3 }), '已下载 1/3')
  assert.equal(label(two, { parts: 3, subtitle: 'P1' }), '已下载')
  assert.equal(label([task('queued', { bvid: 'BVx', epid: 9 })], { url: 'https://www.bilibili.com/bangumi/play/ep9' }), '排队中')
})

test('a request that never answers ends with an error', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 0.01), /没有响应/)
  assert.equal(await withTimeout(Promise.resolve(3), 1), 3)
})

test('cancelling stops queued tasks first and never touches finished ones', async () => {
  const c = harness()
  const task = (id, status) => ({ id, status })
  c.tasks.value = [task('a', 'downloading'), task('b', 'queued'), task('c', 'completed'), task('d', 'paused')]
  await c.cancelLibraryTasks(['a', 'b', 'c'])
  assert.equal(c.deleted.join(), 'b,a')
  await c.cancelLibraryTasks(['d'])
  assert.equal(c.deleted.join(), 'b,a,d')
  assert.equal(c.tasks.value.map(t => t.id).join(), 'a,b,c')
})

test('a row lists the tasks that can still be cancelled', () => {
  const task = (id, status) => ({ id, bvid: 'BV1a', epid: 0, cid: Number(id), status, progress: 0, outputPath: '/' })
  const status = libraryStatus({ url: 'https://www.bilibili.com/video/BV1a', parts: 3, subtitle: '' },
    groupTasks([task('1', 'completed'), task('2', 'downloading'), task('3', 'queued')]), () => true)
  assert.equal(status.pending.join(), '2,3')
})

test('a downloaded row says which quality is on disk', () => {
  const item = { url: 'https://www.bilibili.com/video/BV1a', parts: 1, subtitle: '' }
  const task = (extra = {}) => ({ bvid: 'BV1a', epid: 0, cid: 1, status: 'completed', progress: 100, outputPath: '/a', qualityId: 80, qualityLabel: '1080P 高清', ...extra })
  const status = (tasks, row = {}) => libraryStatus({ ...item, ...row }, groupTasks(tasks), () => true)
  assert.deepEqual({ ...status([task()]) }, { state: 'completed', label: '已下载', done: true, detail: '1080P' })
  assert.equal(status([task(), task({ qualityId: 120, qualityLabel: '4K 超清' })]).detail, '4K')
  assert.equal(status([task({ qualityId: 116, qualityLabel: '1080P 60帧' })]).detail, '1080P 60帧')
  assert.equal(status([task(), task({ cid: 2, qualityId: 64, qualityLabel: '720P 高清' })], { parts: 2 }).detail, undefined)
  assert.equal(status([task()], { parts: 3 }).done, false)
})

test('a collection row counts the videos of its collection', () => {
  const item = { url: 'https://www.bilibili.com/video/BVb', parts: 1, subtitle: '' }
  const task = (bvid, cid, status = 'completed', progress = 100) => ({ bvid, epid: 0, cid, status, progress, outputPath: '/' + cid, qualityId: 80, qualityLabel: '1080P 高清' })
  const status = tasks => libraryStatus(item, groupTasks(tasks), () => true, ['BVa', 'BVb', 'BVc'])
  assert.equal(status([]), undefined)
  // 只下了这一个视频，与普通视频一样
  assert.deepEqual({ ...status([task('BVb', 1)]) }, { state: 'completed', label: '已下载', done: true, detail: '1080P' })
  const others = status([task('BVa', 1)])
  assert.equal(others.label, '合集已下载 1/3')
  assert.equal(others.done, false)
  assert.equal(status([task('BVa', 1), task('BVb', 2)]).detail, '1080P · 合集 2/3')
  const busy = status([task('BVa', 1), task('BVb', 2), task('BVc', 3, 'downloading', 10)])
  assert.equal(busy.label, '下载中 70%')
  assert.equal(busy.detail, '合集 2/3')
  assert.equal(busy.done, true)
  assert.equal(status([task('BVa', 1), task('BVb', 2), task('BVc', 3)]).label, '合集已下载')
  // 一个视频还有分集没下完时不算完成
  assert.equal(status([task('BVa', 1), task('BVa', 4, 'paused', 0)]).detail, '合集 0/3')
})

test('the sidebar opens the page without a login window', () => {
  const c = harness()
  c.activeTab.value = 'parse'
  c.handleTabChange('account')
  assert.equal(c.activeTab.value, 'account')
  assert.equal(c.accountOpened.value, true)
  assert.equal(c.showLoginModal.value, false)
  assert.equal(c.refreshed, 0)
  c.userInfoError.value = true
  c.handleTabChange('account')
  assert.equal(c.refreshed, 1)
})
