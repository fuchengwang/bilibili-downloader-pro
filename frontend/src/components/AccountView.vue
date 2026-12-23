<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import {
  Search, X, Minus, LayoutList, List, ListChecks, Film, Download, Check, LoaderCircle, User as UserIcon
} from 'lucide-vue-next'
import AppSelect from './AppSelect.vue'
import { bilibili, downloader } from '../../wailsjs/go/models'
import { GetFavoriteFolders, GetFavorites, GetWatchHistory, GetSiteVideos, ParseURL, CheckHistoryFiles } from '../../wailsjs/go/main/App'
import { createLibraryFeed } from '../utils/library-feed'
import { accountQualities, batchRange, downloadActions, groupTasks, itemTaskKey, libraryStatus, queueInOrder, usableQuality, wholeCount, withTimeout, type DownloadRange, type LibraryStatus } from '../utils/library-download'
import { toggleQueueTaskSelection } from '../utils/task-queue'

const props = defineProps<{
  userInfo: bilibili.UserInfo | null
  active: boolean
  viewMode: 'comfortable' | 'compact'
  tasks: downloader.DownloadTask[]
  queueDetail: (detail: bilibili.VideoDetail, range: DownloadRange, quality: string) => Promise<{ tasks: downloader.DownloadTask[], skipped: number }>
}>()

const emit = defineEmits<{
  (e: 'open-login'): void
  (e: 'update:view-mode', mode: 'comfortable' | 'compact'): void
  (e: 'open-selector', detail: bilibili.VideoDetail, quality: string, video?: string): void
  (e: 'cancel-tasks', ids: string[]): void
  (e: 'open-tasks', tab: 'queue' | 'history'): void
  (e: 'queued', tasks: downloader.DownloadTask[]): void
  (e: 'session-expired'): void
  (e: 'show-toast', msg: string, type: 'success' | 'error' | 'info'): void
}>()

const ALL_FOLDERS = 0
type Source = 'favorites' | 'history' | 'site'
const sources: Array<{ value: Source, label: string, search: string }> = [
  { value: 'site', label: '全站', search: '搜索全站视频' },
  { value: 'favorites', label: '收藏', search: '搜索收藏' },
  { value: 'history', label: '历史', search: '搜索历史' },
]
const source = ref<Source>('site')
const keyword = ref('')
const query = ref('') // 已提交的关键词，输入停顿后更新
const folders = ref<bilibili.FavoriteFolder[]>([])
const folderId = ref(0)
const searchFolder = ref(ALL_FOLDERS)
const addingKeys = ref(new Set<string>())
const failedKeys = ref(new Map<string, string>())
const searchInput = ref<HTMLInputElement | null>(null)
const root = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)

const accountId = computed(() => props.userInfo?.isLogin ? props.userInfo.mid : 0)
const needsLogin = computed(() => source.value !== 'site' && !accountId.value)
const ready = computed(() => source.value === 'site' ? !!query.value : !!accountId.value) // 全站不需要登录，搜索后才有内容
const isVip = computed(() => props.userInfo?.vipStatus === 1)

const folderOptions = computed(() => [
  // B 站只允许带关键词跨收藏夹查找，因此“全部”只在搜索时出现。
  ...(query.value ? [{ value: ALL_FOLDERS, label: '全部收藏夹' }] : []),
  ...folders.value.map(f => ({ value: f.id, label: f.title, badge: String(f.count) })),
])
const selectedFolder = computed(() => query.value ? searchFolder.value : folderId.value)

let foldersStale = true
const feed = createLibraryFeed<bilibili.LibraryItem>(async cursor => {
  if (source.value === 'site') return GetSiteVideos(query.value, cursor)
  if (source.value === 'history') return GetWatchHistory(query.value, cursor)
  if (foldersStale) {
    const owner = accountId.value
    const list = await GetFavoriteFolders()
    if (owner !== accountId.value) throw new Error('账号已切换')
    foldersStale = false
    folders.value = list || []
    if (!folders.value.some(f => f.id === folderId.value)) folderId.value = folders.value[0]?.id || 0
  }
  if (!folders.value.length) return { items: [], next: '', hasMore: false }
  const all = !!query.value && searchFolder.value === ALL_FOLDERS
  return GetFavorites(all ? folderId.value : selectedFolder.value, query.value, all, cursor)
})
const { items, loading, done, error } = feed

const emptyText = computed(() => {
  if (query.value) return `没有找到与“${query.value}”相关的视频`
  return source.value === 'favorites' ? '这个收藏夹还没有视频' : '还没有观看历史'
})

interface MenuItem { label: string, count?: number, run: () => void }
const menu = ref<{ key: string, items: MenuItem[], style: Record<string, string> } | null>(null)
const menuRef = ref<HTMLElement | null>(null)

// 清晰度是本页自己的选择，与偏好设置无关。
const QUALITY_KEY = 'bbdown-library-quality'
const savedQuality = ref('')
try { savedQuality.value = localStorage.getItem(QUALITY_KEY) || '' } catch { /* 仅在本次使用中生效 */ }
const qualityOptions = computed(() => accountQualities(isVip.value, !!accountId.value))
const quality = computed(() => usableQuality(savedQuality.value, isVip.value, !!accountId.value))
function changeQuality(value: string | number) {
  savedQuality.value = String(value)
  try { localStorage.setItem(QUALITY_KEY, savedQuality.value) } catch { /* 同上 */ }
}

const selectionMode = ref(false)
const selected = ref(new Set<string>())
let anchorKey: string | null = null

const selectable = computed(() => items.value.filter(item => !item.invalid))
const allSelected = computed(() => selected.value.size > 0 && selected.value.size === selectable.value.length)

function exitSelection() {
  selectionMode.value = false
  selected.value = new Set()
  closeMenu()
  anchorKey = null
}

function handleRowClick(item: bilibili.LibraryItem, event: MouseEvent) {
  if (item.invalid) return
  if (!selectionMode.value) {
    if ((event.target as HTMLElement).closest('.row-end, .pick-btn') || !(event.metaKey || event.ctrlKey || event.shiftKey)) return
    selectionMode.value = true
  }
  const next = toggleQueueTaskSelection(selected.value, selectable.value.map(i => i.key), item.key,
    { shiftKey: event.shiftKey, anchorId: anchorKey })
  selected.value = next.selected
  anchorKey = next.anchorId
}

function toggleAll() {
  selected.value = new Set(allSelected.value ? [] : selectable.value.map(item => item.key))
  anchorKey = null
}

const selectedItems = computed(() => selectable.value.filter(item => selected.value.has(item.key)))

// 合集的完整信息只读一次：列表显示后在后台读取，合集数量、下载状态和挑选都用它。
const details = new Map<string, { expires: number, detail: Promise<bilibili.VideoDetail> }>()
function detailOf(item: bilibili.LibraryItem) {
  const cached = details.get(item.url)
  if (cached && cached.expires > Date.now()) return cached.detail
  const detail = withTimeout(ParseURL(item.url), 20)
  details.delete(item.url)
  details.set(item.url, { expires: Date.now() + 15 * 60_000, detail })
  if (details.size > 60) details.delete(details.keys().next().value!)
  detail.then(value => {
    if (value.collectionId) collectionVideos.value.set(value.collectionId, value.episodes.map(ep => ep.bvid))
  }, () => { if (details.get(item.url)?.detail === detail) details.delete(item.url) })
  return detail
}

const collectionVideos = ref(new Map<number, string[]>()) // 合集编号对应的全部视频
const collectionSizes = computed(() => new Map([...collectionVideos.value].map(([id, videos]) => [id, videos.length])))
const triedCollections = new Set<number>()
let sizing = false
async function loadCollectionSizes() {
  if (sizing) return
  sizing = true
  try {
    for (;;) {
      const next = props.active && items.value.find(item => item.collectionId && !collectionSizes.value.has(item.collectionId) && !triedCollections.has(item.collectionId))
      if (!next) break
      triedCollections.add(next.collectionId)
      await detailOf(next).catch(() => {})
    }
  } finally {
    sizing = false
  }
}
watch([items, () => props.active], () => { void loadCollectionSizes() })

// 只收录了一个视频的合集，对用户来说就是一个普通视频。
const inCollection = (item: bilibili.LibraryItem) => !!item.collectionId && collectionSizes.value.get(item.collectionId) !== 1
const videosOf = (item: bilibili.LibraryItem) => inCollection(item) ? collectionVideos.value.get(item.collectionId) || [] : []

const taskGroups = computed(() => groupTasks(props.tasks))
const finishedPaths = computed(() => JSON.stringify([...new Set(items.value.flatMap(item =>
  [itemTaskKey(item.url), ...videosOf(item)].flatMap(key => taskGroups.value.get(key) || [])
    .filter(task => task.status === 'completed' && task.outputPath).map(task => task.outputPath)))]))
const fileStates = ref<Record<string, string>>({})
watch([finishedPaths, () => props.active], async ([list, active], _, onCleanup) => {
  const paths: string[] = JSON.parse(list)
  if (!active || !paths.length) return
  let current = true
  onCleanup(() => { current = false })
  const states = await CheckHistoryFiles(paths).catch(() => null)
  if (current && states) fileStates.value = states
})

const statuses = computed(() => {
  const result = new Map<string, LibraryStatus>()
  for (const item of items.value) {
    const status = addingKeys.value.has(item.key) ? { state: 'adding' as const, label: '正在添加' }
      : libraryStatus(item, taskGroups.value, path => (fileStates.value[path] ?? 'present') === 'present', videosOf(item))
        || (failedKeys.value.has(item.key) ? { state: 'error' as const, label: '添加失败' } : undefined)
    if (status) result.set(item.key, status)
  }
  return result
})
// 正在下载或已经下载好的视频不再给下载按钮；合集里的其他视频从「合集」标签挑选。
const canDownload = (item: bilibili.LibraryItem) => {
  const status = statuses.value.get(item.key)
  return !status?.done && !['adding', 'downloading', 'queued', 'paused'].includes(status?.state || '')
}

const canCancel = (item: bilibili.LibraryItem) => ['downloading', 'queued', 'paused'].includes(statuses.value.get(item.key)?.state || '')

// 一个任务点一下就取消；一行里有多个任务时先写明数量，避免误点全部取消。
function handleCancel(item: bilibili.LibraryItem, event: MouseEvent) {
  if (event.detail > 1) return
  const ids = statuses.value.get(item.key)?.pending || []
  if (menu.value) return closeMenu()
  if (ids.length <= 1) return emit('cancel-tasks', ids)
  void openMenu(event.currentTarget as HTMLElement, [{ label: '取消全部下载', count: ids.length, run: () => emit('cancel-tasks', ids) }], item.key)
}

// 双击「下载」时，第二下会落在刚出现的状态上，不应跳走。
function openStatus(item: bilibili.LibraryItem, event: MouseEvent) {
  if (event.detail > 1) return
  const state = statuses.value.get(item.key)?.state
  if (state === 'adding' || failedKeys.value.has(item.key)) return
  emit('open-tasks', state === 'completed' || state === 'partial' ? 'history' : 'queue')
}

// 选好即离开多选，由每一行显示自己的进展；多次点击依次加入，保持先后顺序。
let adding: Promise<unknown> = Promise.resolve()
function addItems(list: bilibili.LibraryItem[], rangeFor: (item: bilibili.LibraryItem) => DownloadRange) {
  const waiting = list.filter(item => !addingKeys.value.has(item.key))
  const account = accountId.value
  const chosenQuality = quality.value
  const plan = new Map(waiting.map(item => [item.key, rangeFor(item)]))
  for (const item of waiting) {
    addingKeys.value.add(item.key)
    failedKeys.value.delete(item.key)
  }
  const queued = new Set<number>() // 几个视频同属一个合集时，合集只加入一次
  let skipped = 0
  let reason = ''
  adding = adding.then(async () => {
    const outcome = await queueInOrder(waiting, async item => {
      const range = plan.get(item.key)!
      if (range === 'all' && queued.has(item.collectionId)) return []
      const added = await withTimeout(props.queueDetail(await detailOf(item), range, chosenQuality), 60)
      if (range === 'all') queued.add(item.collectionId)
      skipped += added.skipped
      return added.tasks
    }, (item, error: any) => {
      addingKeys.value.delete(item.key)
      if (error) reason = error?.message || String(error)
    }, () => account !== accountId.value)
    for (const item of waiting) addingKeys.value.delete(item.key)
    if (account !== accountId.value) return
    if (outcome.results.length) emit('queued', outcome.results)
    if (skipped) emit('show-toast', `合集中有 ${skipped} 个视频读取失败，已跳过`, 'error')
    const added = new Set(outcome.added)
    const failed = waiting.filter(item => !added.has(item.key))
    for (const item of failed) failedKeys.value.set(item.key, reason)
    if (failed.length) emit('show-toast', failed.length === 1 ? `添加失败：${reason}` : `${failed.length} 个添加失败：${reason}`, 'error')
  })
}

async function openSelector(item: bilibili.LibraryItem, parts = false) {
  if (openingKey.value) return
  openingKey.value = item.key
  try {
    const detail = await detailOf(item)
    if (props.active) emit('open-selector', detail, quality.value, parts ? itemTaskKey(item.url) : '')
  } catch (err: any) {
    emit('show-toast', '读取失败：' + (err?.message || err), 'error')
  } finally {
    openingKey.value = ''
  }
}

function handleBatchDownload(event: MouseEvent) {
  const list = selectedItems.value
  if (!list.length) return
  if (menu.value) return closeMenu()
  if (list.length === 1) return handleDownload(list[0], event)
  const add = (whole: boolean) => {
    exitSelection()
    addItems(list, item => batchRange({ ...item, collectionId: inCollection(item) ? item.collectionId : 0 }, whole))
  }
  const collections = list.filter(inCollection)
  if (!collections.length) return add(false)
  return openMenu(event.currentTarget as HTMLElement, [
    { label: '仅下载所选视频', count: list.length, run: () => add(false) },
    { label: '包含所属合集', get count() { return wholeCount(list.map(item => ({ collectionId: inCollection(item) ? item.collectionId : 0 })), collectionSizes.value) }, run: () => add(true) },
  ])
}

let loadedAt = 0
function reload() {
  loadedAt = Date.now()
  if (ready.value) void feed.reset()
  else feed.clear()
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
function submitSearch() {
  clearTimeout(searchTimer)
  const text = keyword.value.trim()
  if (text === query.value) return
  if (!query.value || !text) searchFolder.value = ALL_FOLDERS
  query.value = text
  reload()
}
watch(keyword, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(submitSearch, 400)
})

function switchSource(next: Source) {
  if (source.value === next) return refresh() // 再点一次当前标签即刷新
  clearTimeout(searchTimer)
  query.value = keyword.value.trim()
  source.value = next
  reload()
  if (next === 'site') searchInput.value?.focus()
}

function changeFolder(value: string | number) {
  if (query.value) searchFolder.value = Number(value)
  else folderId.value = Number(value)
  reload()
}

function refresh() {
  if (loading.value || !ready.value) return
  failedKeys.value.clear()
  foldersStale = true
  scroller()?.scrollTo({ top: 0 })
  reload()
}

watch(accountId, id => {
  clearTimeout(searchTimer)
  feed.clear()
  foldersStale = true
  folders.value = []
  folderId.value = 0
  searchFolder.value = ALL_FOLDERS
  keyword.value = query.value = ''
  addingKeys.value.clear()
  failedKeys.value.clear()
  exitSelection()
  if (ready.value) reload()
}, { immediate: true })

watch(error, message => {
  if (message.includes('登录已失效')) emit('session-expired')
})

// The page area scrolls, shared by every tab: load ahead of its lower edge and
// put this list back where it was when the user returns to it.
let observer: IntersectionObserver | undefined
let savedScroll = 0
const scroller = () => root.value?.closest<HTMLElement>('.page-content') || null
function observeEnd() {
  observer?.disconnect()
  if (sentinel.value) observer?.observe(sentinel.value)
}
onMounted(() => {
  observer = new IntersectionObserver(entries => {
    if (ready.value && entries.some(entry => entry.isIntersecting)) void feed.loadMore()
  }, { root: scroller(), rootMargin: '0px 0px 400px 0px' })
  observeEnd()
  if (source.value === 'site') searchInput.value?.focus()
})
onUnmounted(() => {
  clearTimeout(searchTimer)
  exitSelection()
  closeMenu()
  observer?.disconnect()
  feed.clear()
})
// Observing again reports the current position, so a short page keeps loading.
watch([sentinel, loading], () => { if (!loading.value) observeEnd() }, { flush: 'post' })
watch(() => props.active, async active => {
  const area = scroller()
  if (!area) return
  if (!active) { savedScroll = area.scrollTop; closeMenu(); return }
  await nextTick()
  // 离开较久后回来，直接给出最新内容。
  if (Date.now() - loadedAt > 5 * 60_000 && !selectionMode.value) return refresh()
  area.scrollTop = savedScroll
})

function handleEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !props.active) return
  if (menu.value) closeMenu()
  else if (selectionMode.value) exitSelection()
}
onMounted(() => window.addEventListener('keydown', handleEscape))
onUnmounted(() => window.removeEventListener('keydown', handleEscape))

// 普通视频点一次就下载；属于合集或有多集时，在按钮旁选要下哪些。
const openingKey = ref('')
async function handleDownload(item: bilibili.LibraryItem, event: MouseEvent) {
  const button = event.currentTarget as HTMLElement
  const add = (range: DownloadRange) => { if (selectionMode.value) exitSelection(); addItems([item], () => range) }
  closeMenu()
  if (!item.collectionId && item.parts <= 1 && item.url.includes('/video/')) return add('one')
  if (openingKey.value) return
  openingKey.value = item.key
  try {
    const detail = await detailOf(item)
    const actions = detail.hasLinkedEpisode ? downloadActions(detail, item.parts) : []
    if (detail.hasLinkedEpisode && !actions.length) return add('one')
    if (!props.active || !button.isConnected) return
    if (!actions.length) return emit('open-selector', detail, quality.value)
    await openMenu(button, actions.map(({ value, label, count }) => ({ label, count, run: () => {
      if (value !== 'choose') return add(value)
      if (selectionMode.value) exitSelection()
      emit('open-selector', detail, quality.value, inCollection(item) ? '' : itemTaskKey(item.url))
    } })), item.key)
  } catch (err: any) {
    emit('show-toast', '读取失败：' + (err?.message || err), 'error')
  } finally {
    openingKey.value = ''
  }
}

async function openMenu(button: HTMLElement, items: MenuItem[], key = '') {
  const rect = button.getBoundingClientRect()
  const below = rect.bottom + items.length * 34 + 24 < window.innerHeight
  menu.value = { key, items, style: {
    right: `${window.innerWidth - rect.right}px`,
    ...(below ? { top: `${rect.bottom + 6}px` } : { bottom: `${window.innerHeight - rect.top + 6}px` }),
  } }
  for (const name of ['scroll', 'resize', 'pointerdown']) window.addEventListener(name, handleMenuDismiss, true)
  await nextTick()
  menuRef.value?.querySelector('button')?.focus({ preventScroll: true })
}

function closeMenu() {
  menu.value = null
  for (const name of ['scroll', 'resize', 'pointerdown']) window.removeEventListener(name, handleMenuDismiss, true)
}

function handleMenuDismiss(event: Event) {
  if (!(event.target instanceof Node && menuRef.value?.contains(event.target))) closeMenu()
}

function runMenuItem(item: MenuItem) {
  closeMenu()
  item.run()
}

function normalizeImg(url: string) {
  return url.replace(/^(?:http:)?\/\//, 'https://')
}

// 列表只需要小图，避免逐条下载原始封面。
function thumbnail(url: string) {
  const image = normalizeImg(url)
  return /\.hdslb\.com\/bfs\/[^@]+$/.test(image) ? `${image}@240w_150h_1c.jpg` : image
}

function partsText(item: bilibili.LibraryItem) {
  return item.parts > 1 ? `共 ${item.parts} 集` : ''
}

function formatTime(seconds: number) {
  if (!seconds) return ''
  const date = new Date(seconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  if (source.value === 'history') {
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
    if (date.toDateString() === now.toDateString()) return `今天 ${clock}`
    if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return `昨天 ${clock}`
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
</script>

<template>
  <div ref="root" class="account-container">
      <!-- 一条工具栏：平时用来查找，多选时原位换成对所选视频的操作。 -->
      <div class="toolbar">
        <template v-if="selectionMode">
          <button type="button" class="select-all" role="checkbox" :aria-checked="allSelected ? true : selected.size ? 'mixed' : false" :disabled="!selectable.length" @click="toggleAll">
            <span class="check-box" :class="{ checked: selected.size > 0 }" aria-hidden="true">
              <Check v-if="allSelected" :size="12" :stroke-width="3" /><Minus v-else-if="selected.size" :size="12" :stroke-width="3" />
            </span>
            <span>全选</span>
          </button>
          <span class="select-status" role="status">{{ selected.size ? `已选 ${selected.size} 个` : '' }}</span>
          <div class="toolbar-end">
            <div class="quality-select">
              <AppSelect aria-label="清晰度" :model-value="quality" :options="qualityOptions" @change="changeQuality" />
            </div>
            <button class="btn-secondary tool-btn" @click="exitSelection">取消</button>
            <button class="btn-primary tool-btn" :disabled="!selected.size" @click="handleBatchDownload"><Download :size="14" /><span>下载</span></button>
          </div>
        </template>
        <template v-else>
          <div class="source-tabs" role="group" aria-label="内容">
            <button v-for="tab in sources" :key="tab.value" class="tab-btn" :class="{ active: source === tab.value }" :aria-pressed="source === tab.value" @click="switchSource(tab.value)">{{ tab.label }}</button>
          </div>
          <div v-if="source === 'favorites' && folders.length" class="folder-select">
            <AppSelect aria-label="收藏夹" :model-value="selectedFolder" :options="folderOptions" @change="changeFolder" />
          </div>
          <div class="search-box">
            <Search :size="14" class="search-icon" />
            <input ref="searchInput" v-model="keyword" type="text" class="search-input" :placeholder="sources.find(tab => tab.value === source)!.search" :disabled="needsLogin" @keyup.enter="submitSearch" />
            <button v-if="keyword" class="search-clear" title="清空" aria-label="清空搜索" @click="keyword = ''; submitSearch()"><X :size="13" /></button>
          </div>
          <div class="quality-select">
            <AppSelect aria-label="清晰度" :model-value="quality" :options="qualityOptions" @change="changeQuality" />
          </div>
          <div class="view-toggle" role="group" aria-label="视图切换">
            <button type="button" class="view-toggle-btn" :class="{ active: viewMode === 'comfortable' }" title="大列表" aria-label="大列表" @click="emit('update:view-mode', 'comfortable')"><LayoutList :size="14" /></button>
            <button type="button" class="view-toggle-btn" :class="{ active: viewMode === 'compact' }" title="小列表" aria-label="小列表" @click="emit('update:view-mode', 'compact')"><List :size="14" /></button>
          </div>
          <button class="btn-secondary tool-btn" :disabled="!selectable.length" @click="selectionMode = true"><ListChecks :size="14" /><span>多选</span></button>
        </template>
      </div>

      <div v-if="!ready && !needsLogin" class="empty-state">
        <div class="empty-icon-box"><Search :size="28" /></div>
        <h3 class="empty-title">输入关键词，搜索全站视频</h3>
      </div>
      <div v-else-if="!ready" class="empty-state">
        <div class="empty-icon-box"><UserIcon :size="32" /></div>
        <h3 class="empty-title">登录后查看收藏和历史</h3>
        <button class="btn-primary" @click="emit('open-login')">登录 B 站账号</button>
      </div>

      <div v-if="items.length" class="video-list" :class="{ 'is-compact': viewMode === 'compact' }">
        <div v-for="item in items" :key="item.key" class="video-row" :class="{ 'is-invalid': item.invalid, 'is-busy': openingKey === item.key || menu?.key === item.key, 'is-selecting': selectionMode && !item.invalid, 'is-selected': selected.has(item.key), 'is-done': statuses.get(item.key)?.done }" @click="handleRowClick(item, $event)">
          <button v-if="selectionMode" type="button" class="row-check" role="checkbox" :aria-checked="selected.has(item.key)" :aria-label="`选择 ${item.title}`" :disabled="item.invalid">
            <span class="check-box" :class="{ checked: selected.has(item.key) }"><Check v-if="selected.has(item.key)" :size="12" :stroke-width="3" /></span>
          </button>
          <div v-if="viewMode !== 'compact'" class="cover-box">
            <img v-if="item.cover && !item.invalid" :src="thumbnail(item.cover)" class="cover-img" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="" />
            <Film v-else :size="20" />
            <span v-if="item.durationStr && !item.invalid" class="duration-badge">{{ item.durationStr }}</span>
            <span v-if="statuses.get(item.key)?.done" class="cover-done" aria-hidden="true"><Check :size="15" :stroke-width="3" /></span>
          </div>
          <div class="video-text">
            <div class="video-title" :title="item.title"><button v-if="inCollection(item) && !item.invalid" type="button" class="collection-tag pick-btn" title="选择合集里的视频" @click.stop="openSelector(item)">合集</button><button v-if="item.parts > 1 && !item.invalid" type="button" class="collection-tag is-parts pick-btn" title="选择集数" @click.stop="openSelector(item, true)">分P</button>{{ item.title }}</div>
            <div v-if="viewMode === 'compact'" class="video-columns">
              <span v-if="item.subtitle" class="video-sub" :title="item.subtitle">{{ item.subtitle }}</span>
              <button v-else-if="item.parts > 1 && !item.invalid" type="button" class="parts-link pick-btn" title="选择集数" @click.stop="openSelector(item, true)">{{ partsText(item) }}</button>
              <span class="col-owner" :title="item.owner">{{ item.owner }}</span>
              <span class="col-duration">{{ item.invalid ? '' : item.durationStr }}</span>
              <span class="col-time" :class="{ 'is-covered': statuses.has(item.key) }">{{ formatTime(item.time) }}</span>
            </div>
            <div v-else class="video-meta">
              <span v-if="item.owner" class="video-owner">{{ item.owner }}</span>
              <span v-if="item.time">{{ formatTime(item.time) }}</span>
              <span v-if="item.subtitle" class="video-sub" :title="item.subtitle">{{ item.subtitle }}</span>
              <button v-else-if="item.parts > 1 && !item.invalid" type="button" class="parts-link pick-btn" title="选择集数" @click.stop="openSelector(item, true)">{{ partsText(item) }}</button>
            </div>
          </div>
          <span v-if="item.invalid && viewMode !== 'compact'" class="invalid-text">已失效</span>
          <div v-if="!item.invalid" class="row-end" :class="{ 'has-status': statuses.has(item.key), 'can-download': !selectionMode && canDownload(item) }">
            <button v-if="!selectionMode && canDownload(item)" class="btn-secondary small-btn download-btn" aria-label="下载" @click="handleDownload(item, $event)"><Download :size="13" /><span v-if="!statuses.has(item.key)">下载</span></button>
            <button v-if="!selectionMode && canCancel(item)" class="btn-secondary small-btn download-btn cancel-btn" title="取消下载" aria-label="取消下载" @click="handleCancel(item, $event)"><X :size="13" /><span v-if="viewMode !== 'compact'">取消</span></button>
            <button v-if="statuses.get(item.key)" type="button" class="row-status" :class="`is-${statuses.get(item.key)!.state}`" :title="failedKeys.get(item.key) || undefined" :tabindex="selectionMode ? -1 : undefined" @click="selectionMode || openStatus(item, $event)">
              <span class="status-main">
                <LoaderCircle v-if="statuses.get(item.key)!.state === 'adding'" :size="12" class="spinner" />
                <Check v-else-if="statuses.get(item.key)!.state === 'completed'" :size="12" :stroke-width="3" />
                <span>{{ statuses.get(item.key)!.label }}</span>
              </span>
              <span v-if="statuses.get(item.key)!.detail" class="status-detail">{{ statuses.get(item.key)!.detail }}</span>
            </button>
          </div>
          <span v-if="statuses.get(item.key)?.progress !== undefined" class="row-progress" :style="{ transform: `scaleX(${statuses.get(item.key)!.progress! / 100})` }" aria-hidden="true"></span>
        </div>
      </div>

      <div v-if="error" class="list-status" role="alert">
        <span>{{ error }}</span>
        <button class="btn-secondary small-btn" @click="feed.retry()">重试</button>
      </div>
      <div v-else-if="loading" class="list-status" role="status"><LoaderCircle :size="14" class="spinner" /><span>正在加载…</span></div>
      <div v-else-if="done && !items.length" class="list-status is-empty">{{ emptyText }}</div>
      <div v-else-if="done" class="list-status">没有更多了</div>
      <div ref="sentinel" class="list-end" aria-hidden="true"></div>

      <Teleport to="body">
        <div v-if="menu" ref="menuRef" class="download-menu" role="menu" :style="menu.style">
          <button v-for="entry in menu.items" :key="entry.label" type="button" role="menuitem" @click="runMenuItem(entry)"><span>{{ entry.label }}</span><span v-if="entry.count" class="menu-count">{{ entry.count }}</span></button>
        </div>
      </Teleport>
  </div>
</template>

<style scoped>
.account-container {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 920px;
  margin: 0 auto;
}

.video-title,
.video-owner,
.video-sub,
.col-owner {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.small-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
  gap: 4px;
  flex-shrink: 0;
}

/* One row, one control height, the same bordered controls as the other pages.
   Left: what is listed. Middle: search takes the free space. Right: how to
   download and show it. Stays reachable while scrolling. */
.toolbar {
  --control-height: 32px;
  --control-radius: var(--radius-sm);
  position: sticky;
  top: -12px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  margin-top: -8px;
  margin-bottom: 8px;
  background: var(--bg-app);
}

.toolbar-end { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.tool-btn { height: var(--control-height); padding: 0 12px; gap: 5px; border-radius: var(--control-radius); font-size: 12px; flex-shrink: 0; }
.btn-primary.tool-btn { min-width: 84px; }
.toolbar button:disabled { opacity: 0.4; cursor: default; }

/* Lines up with the checkboxes of the rows below. */
.select-all { height: var(--control-height); gap: 14px; padding: 0 6px 0 15px; background: transparent; color: var(--text-primary); font-size: 12px; }
.select-status { font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }

.row-check { padding: 0; background: transparent; flex-shrink: 0; }

.check-box {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1.5px solid var(--neutral-25);
  border-radius: 5px;
  color: var(--bg-app);
}

.check-box.checked { border-color: var(--bili-pink); background: var(--bili-pink); }
.video-row.is-selecting { cursor: pointer; }
.video-row.is-selected { background: var(--bg-card-hover); }
.row-check:disabled { opacity: 0.35; cursor: default; }

.download-menu {
  position: fixed;
  z-index: 900;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 132px;
  padding: 5px;
  background: var(--bg-popover);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border: 1px solid var(--border-popover);
  border-radius: 12px;
  box-shadow: var(--shadow-popover);
}

.download-menu button {
  justify-content: space-between;
  gap: 18px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
}

.menu-count { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.download-menu button:hover, .download-menu button:focus-visible { background: var(--neutral-08); }

.source-tabs,
.view-toggle {
  display: inline-flex;
  flex-shrink: 0;
  gap: 2px;
  height: var(--control-height);
  padding: 2px;
  background: var(--segmented-track-bg);
  border: 1px solid var(--border-hairline);
  border-radius: var(--control-radius);
}

.tab-btn,
.view-toggle-btn {
  height: 100%;
  padding: 0 14px;
  font-size: 12px;
  background: transparent;
  color: var(--text-muted);
  border-radius: calc(var(--control-radius) - 3px);
}

.view-toggle-btn { width: 28px; padding: 0; }
:is(.tab-btn, .view-toggle-btn):hover:not(.active) { color: var(--text-primary); }

:is(.tab-btn, .view-toggle-btn).active {
  background: var(--segmented-active-bg);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: var(--segmented-active-shadow);
}

.folder-select { flex: 0 1 auto; min-width: 110px; max-width: 220px; }
.quality-select { flex-shrink: 0; }
:is(.folder-select, .quality-select) :deep(.app-select-trigger) { height: var(--control-height); font-size: 12px; border-radius: var(--control-radius); }
.folder-select :deep(.trigger-badge) { padding: 0; background: none; font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }

.search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1 10 110px;
  min-width: 110px;
  height: var(--control-height);
  padding: 0 8px 0 11px;
  background: var(--bg-control);
  border: 1px solid var(--border-subtle);
  border-radius: var(--control-radius);
  box-shadow: var(--surface-highlight);
  transition: border-color var(--transition-fast);
}

.search-box:focus-within { border-color: var(--border-focus); }
.search-icon { color: var(--text-muted); flex-shrink: 0; }

.search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  background: transparent;
  border: none;
  font-size: 12px;
  caret-color: var(--bili-pink);
}

.search-input:focus { box-shadow: none; }
.search-clear { padding: 2px; background: transparent; color: var(--text-muted); }
.search-clear:hover { color: var(--text-primary); }

.video-list {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  box-shadow: var(--surface-highlight), var(--shadow-sm);
}

.video-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px;
  /* Long lists skip layout and paint for rows outside the view. The fixed
     height keeps the scroll length exact when the view mode changes. */
  height: 81px;
  content-visibility: auto;
}

.video-row + .video-row { border-top: 1px solid var(--border-hairline); }
.video-row:hover, .video-row.is-busy { background: var(--bg-card-hover); }
.video-row.is-invalid .cover-box,
.video-row.is-invalid .video-text { opacity: 0.5; }

.cover-box {
  position: relative;
  display: grid;
  place-items: center;
  width: 96px;
  height: 60px;
  flex-shrink: 0;
  overflow: hidden;
  border-radius: 8px;
  background: var(--neutral-05);
  color: var(--text-muted);
}

.cover-img { width: 100%; height: 100%; object-fit: cover; }

.duration-badge {
  position: absolute;
  right: 3px;
  bottom: 3px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.video-text { flex: 1; min-width: 0; }

.video-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.collection-tag {
  display: inline-block;
  height: auto;
  margin-right: 7px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--episode-selected-bg);
  color: var(--bili-pink);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
  vertical-align: 1px;
  font-variant-numeric: tabular-nums;
}

.collection-tag:hover { background: var(--bili-pink); color: #fff; }
.collection-tag.is-parts { background: var(--neutral-08); color: var(--text-secondary); }
.collection-tag.is-parts:hover { background: var(--text-secondary); color: var(--bg-card); }

.video-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 6px;
  line-height: 16px;
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.video-meta > span { flex-shrink: 0; }
.video-meta > .video-owner { max-width: 160px; }
.video-meta > .video-sub { flex-shrink: 1; min-width: 0; }
.invalid-text { font-size: 11.5px; color: var(--text-muted); }

/* Already on disk: a check over the dimmed cover, a quieter title and a filled
   label, so finished rows stand apart at a glance. */
.cover-done {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
}
.cover-done svg { box-sizing: content-box; padding: 5px; border-radius: 50%; background: #0d8a61; }
.is-done .video-title { color: var(--text-secondary); }

/* The status keeps its place; the button appears to its left. */
.video-row { position: relative; }
.row-end { display: flex; align-items: center; justify-content: flex-end; gap: 10px; min-width: 84px; flex-shrink: 0; }
.download-btn { min-width: 72px; opacity: 0; }
.has-status .download-btn { min-width: 0; width: 28px; padding: 0; }

.has-status .cancel-btn { width: auto; padding: 0 10px; }
.is-compact .has-status .cancel-btn { width: 28px; padding: 0; }
.is-compact .video-row:is(:hover, .is-busy) .cancel-btn ~ .row-status .status-detail { display: none; }

.row-status {
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  gap: 4px;
  padding: 0;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.status-main { display: inline-flex; align-items: center; gap: 4px; line-height: 16px; }
.status-detail { font-size: 11px; font-weight: 400; line-height: 14px; color: var(--text-muted); }
.is-completed .status-main { height: 22px; padding: 0 9px 0 7px; border-radius: 11px; background: color-mix(in srgb, var(--success) 14%, transparent); color: var(--success); font-weight: 600; }
.row-status.is-partial { color: var(--success); }
.row-status.is-downloading { color: var(--bili-pink); }
.row-status.is-error { color: var(--danger); }
.is-selecting .row-status { cursor: inherit; }
.row-status:not(.is-adding):hover .status-main > span { text-decoration: underline; text-underline-offset: 3px; }
.is-selecting .row-status:hover .status-main > span { text-decoration: none; }

.video-row:hover .download-btn,
.video-row:has(:focus-visible) .download-btn,
.video-row.is-busy .download-btn { opacity: 1; }

.row-progress {
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  background: var(--bili-pink);
  transform-origin: left;
  transition: transform 0.3s linear;
}

.parts-link { flex-shrink: 0; padding: 0; background: transparent; color: inherit; font-size: inherit; font-weight: inherit; }
.parts-link:hover { color: var(--text-primary); text-decoration: underline; text-underline-offset: 3px; }

/* One line per video. The buttons cover the columns while a row is hovered. */
.is-compact .video-row { height: 38px; padding: 0 14px; }

.is-compact .video-text { display: flex; align-items: center; gap: 16px; }
.is-compact .video-title { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 500; }

.video-columns {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.video-columns .video-sub { max-width: 150px; }
.col-owner { width: 110px; }
.col-duration { width: 54px; text-align: right; }
.col-time { width: 76px; text-align: right; white-space: nowrap; }
.is-compact .row-end { position: absolute; right: 14px; min-width: 76px; }
.is-compact .row-status { flex-direction: row-reverse; align-items: center; gap: 8px; }
.is-compact .is-completed .status-main { height: 20px; }
/* A labelled row gives up its time and length columns to the label. */
.is-compact .video-row:has(.has-status) .col-duration { visibility: hidden; }
.is-compact .col-time.is-covered,
.is-compact .video-row:hover .col-time,
.is-compact .video-row.is-busy .col-time,
.is-compact .video-row:has(:focus-visible) .col-time { visibility: hidden; }
.is-compact .small-btn { height: 26px; }

.list-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.list-status.is-empty { padding-top: 88px; font-size: 13px; }
.list-end { height: 1px; }

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding-top: 88px;
}

.empty-icon-box {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: var(--radius-md);
  background: var(--neutral-05);
  color: var(--text-muted);
}

.empty-title { font-size: 14px; font-weight: 600; }

.spinner { animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
