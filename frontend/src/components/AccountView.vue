<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import {
  Search, X, Minus, LayoutList, List, LogOut, Film, Crown, Coins, Sparkles, Download, Check, LoaderCircle, User as UserIcon
} from 'lucide-vue-next'
import AppSelect from './AppSelect.vue'
import { bilibili, downloader } from '../../wailsjs/go/models'
import { GetFavoriteFolders, GetFavorites, GetWatchHistory, Logout, ParseURL } from '../../wailsjs/go/main/App'
import { createLibraryFeed } from '../utils/library-feed'
import { accountQualities, batchRange, downloadActions, queueInOrder, usableQuality, wholeCount, type DownloadRange } from '../utils/library-download'
import { toggleQueueTaskSelection } from '../utils/task-queue'

const props = defineProps<{
  userInfo: bilibili.UserInfo | null
  active: boolean
  viewMode: 'comfortable' | 'compact'
  queueDetail: (detail: bilibili.VideoDetail, range: DownloadRange, quality: string) => Promise<{ tasks: downloader.DownloadTask[], skipped: number }>
}>()

const emit = defineEmits<{
  (e: 'open-login'): void
  (e: 'update:view-mode', mode: 'comfortable' | 'compact'): void
  (e: 'logout-success'): void
  (e: 'open-selector', detail: bilibili.VideoDetail, quality: string): void
  (e: 'queued', tasks: downloader.DownloadTask[]): void
  (e: 'session-expired'): void
  (e: 'show-toast', msg: string, type: 'success' | 'error' | 'info'): void
}>()

const ALL_FOLDERS = 0
const source = ref<'favorites' | 'history'>('favorites')
const keyword = ref('')
const query = ref('') // 已提交的关键词，输入停顿后更新
const folders = ref<bilibili.FavoriteFolder[]>([])
const folderId = ref(0)
const searchFolder = ref(ALL_FOLDERS)
const busyKey = ref('')
const addedKeys = ref(new Set<string>())
const root = ref<HTMLElement | null>(null)
const sentinel = ref<HTMLElement | null>(null)

const accountId = computed(() => props.userInfo?.isLogin ? props.userInfo.mid : 0)
const isVip = computed(() => props.userInfo?.vipStatus === 1)

const folderOptions = computed(() => [
  // B 站只允许带关键词跨收藏夹查找，因此“全部”只在搜索时出现。
  ...(query.value ? [{ value: ALL_FOLDERS, label: '全部收藏夹' }] : []),
  ...folders.value.map(f => ({ value: f.id, label: f.title, badge: String(f.count) })),
])
const selectedFolder = computed(() => query.value ? searchFolder.value : folderId.value)

let foldersStale = true
const feed = createLibraryFeed<bilibili.LibraryItem>(async cursor => {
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
const qualityOptions = computed(() => accountQualities(isVip.value))
const quality = computed(() => usableQuality(savedQuality.value, isVip.value))
function changeQuality(value: string | number) {
  savedQuality.value = String(value)
  try { localStorage.setItem(QUALITY_KEY, savedQuality.value) } catch { /* 同上 */ }
}

const selectionMode = ref(false)
const selected = ref(new Set<string>())
const batchProgress = ref<{ done: number, total: number } | null>(null)
let anchorKey: string | null = null
let batchRun = 0

const selectable = computed(() => items.value.filter(item => !item.invalid))
const allSelected = computed(() => selected.value.size > 0 && selected.value.size === selectable.value.length)

// 退出多选同时停止尚未加入的批量下载
function exitSelection() {
  batchRun++
  batchProgress.value = null
  selectionMode.value = false
  selected.value = new Set()
  closeMenu()
  anchorKey = null
}

function handleRowClick(item: bilibili.LibraryItem, event: MouseEvent) {
  if (item.invalid || batchProgress.value) return
  if (!selectionMode.value) {
    if ((event.target as HTMLElement).closest('.row-actions') || !(event.metaKey || event.ctrlKey || event.shiftKey)) return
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

// 勾选时就查好合集有多少个视频，点下载时数字已经在了；查不到就不显示。
const collectionSizes = ref(new Map<number, number>())
let sizing = false
watch(selectedItems, async () => {
  if (sizing) return
  sizing = true
  const tried = new Set<number>()
  for (;;) {
    const next = selectedItems.value.find(item => item.collectionId && !collectionSizes.value.has(item.collectionId) && !tried.has(item.collectionId))
    if (!next) break
    tried.add(next.collectionId)
    const detail = await ParseURL(next.url).catch(() => null)
    if (detail?.collectionId) collectionSizes.value.set(next.collectionId, detail.episodes.length)
  }
  sizing = false
})

// 勾选里带合集时才需要问一句，其余情况点一次就下载。
function handleBatchDownload(event: MouseEvent) {
  if (batchProgress.value || !selected.value.size) return
  if (!selectedItems.value.some(item => item.collectionId)) return void downloadSelected(false)
  if (menu.value) return closeMenu()
  return openMenu(event.currentTarget as HTMLElement, '', [
    { label: '仅下载所选视频', count: selected.value.size, run: () => void downloadSelected(false) },
    { label: '包含所属合集', get count() { return wholeCount(selectedItems.value, collectionSizes.value) }, run: () => void downloadSelected(true) },
  ])
}

async function downloadSelected(wholeCollections: boolean) {
  if (batchProgress.value || !selected.value.size) return
  const run = ++batchRun
  const list = selectedItems.value
  const queued = new Set<number>() // 几个视频同属一个合集时，合集只加入一次
  batchProgress.value = { done: 0, total: list.length }
  let skipped = 0
  const chosenQuality = quality.value
  const outcome = await queueInOrder(list, async item => {
    if (wholeCollections && queued.has(item.collectionId)) return []
    const added = await props.queueDetail(await ParseURL(item.url), batchRange(item, wholeCollections), chosenQuality)
    skipped += added.skipped
    if (item.collectionId) queued.add(item.collectionId)
    return added.tasks
  },
    done => { if (run === batchRun) batchProgress.value = { done, total: list.length } },
    () => run !== batchRun)
  if (outcome.added.length) {
    addedKeys.value = new Set([...addedKeys.value, ...outcome.added])
    emit('queued', outcome.results)
    if (skipped) emit('show-toast', `合集中有 ${skipped} 个视频读取失败，已跳过`, 'error')
  }
  if (run !== batchRun) return
  batchProgress.value = null
  const added = new Set(outcome.added)
  selected.value = new Set(list.map(item => item.key).filter(key => !added.has(key)))
  if (outcome.failed) {
    emit('show-toast', outcome.aborted ? '连续添加失败，已停止，未添加的仍保持勾选' : `${outcome.failed} 个添加失败，仍保持勾选，可重试`, 'error')
  } else {
    exitSelection()
  }
}

let loadedAt = 0
function reload() {
  loadedAt = Date.now()
  void feed.reset()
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

function switchSource(next: 'favorites' | 'history') {
  if (source.value === next) return refresh() // 再点一次当前标签即刷新
  clearTimeout(searchTimer)
  query.value = keyword.value.trim()
  source.value = next
  reload()
}

function changeFolder(value: string | number) {
  if (query.value) searchFolder.value = Number(value)
  else folderId.value = Number(value)
  reload()
}

function refresh() {
  if (loading.value || !accountId.value) return
  addedKeys.value = new Set()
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
  addedKeys.value = new Set()
  exitSelection()
  if (id) reload()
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
    if (entries.some(entry => entry.isIntersecting)) void feed.loadMore()
  }, { root: scroller(), rootMargin: '0px 0px 400px 0px' })
  observeEnd()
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
  else if (selectionMode.value && !batchProgress.value) exitSelection()
}
onMounted(() => window.addEventListener('keydown', handleEscape))
onUnmounted(() => window.removeEventListener('keydown', handleEscape))

async function runForItem(item: bilibili.LibraryItem, action: () => Promise<void>) {
  if (busyKey.value) return
  busyKey.value = item.key
  try {
    await action()
  } catch (err: any) {
    emit('show-toast', '添加任务失败: ' + (err?.message || err), 'error')
  } finally {
    busyKey.value = ''
  }
}

async function addToQueue(item: bilibili.LibraryItem, detail: bilibili.VideoDetail, range: DownloadRange) {
  const { tasks, skipped } = await props.queueDetail(detail, range, quality.value)
  addedKeys.value = new Set(addedKeys.value).add(item.key)
  emit('queued', tasks)
  if (skipped) emit('show-toast', `合集中有 ${skipped} 个视频读取失败，已跳过`, 'error')
}

// 普通视频点一次就下载；属于合集或有多集时，在按钮旁选要下哪些。
function handleDownload(item: bilibili.LibraryItem, event: MouseEvent) {
  const button = event.currentTarget as HTMLElement
  closeMenu()
  return runForItem(item, async () => {
    const detail = await ParseURL(item.url)
    const actions = detail.hasLinkedEpisode ? downloadActions(detail, item.parts) : []
    if (detail.hasLinkedEpisode && !actions.length) return addToQueue(item, detail, 'one')
    if (!props.active || selectionMode.value || !button.isConnected) return
    if (!actions.length) { emit('open-selector', detail, quality.value); return }
    await openMenu(button, item.key, actions.map(({ value, label, count }) => ({ label, count, run: () => {
      if (value === 'choose') emit('open-selector', detail, quality.value)
      else void runForItem(item, () => addToQueue(item, detail, value))
    } })))
  })
}

async function openMenu(button: HTMLElement, key: string, items: MenuItem[]) {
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

async function handleLogout() {
  try {
    await Logout()
    emit('logout-success')
  } catch (err: any) {
    emit('show-toast', '退出登录失败: ' + (err?.message || err), 'error')
  }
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
    <div v-if="!userInfo?.isLogin" class="empty-state">
      <div class="empty-icon-box"><UserIcon :size="32" /></div>
      <h3 class="empty-title">登录后查看收藏和历史</h3>
      <button class="btn-primary" @click="emit('open-login')">登录 B 站账号</button>
    </div>

    <template v-else>
      <section class="account-card" aria-label="账号信息">
        <div class="avatar-wrap">
          <img v-if="userInfo.face" :src="normalizeImg(userInfo.face)" class="account-avatar" referrerpolicy="no-referrer" alt="" />
          <div v-else class="account-avatar avatar-fallback"><UserIcon :size="20" /></div>
          <span class="level-badge">LV{{ userInfo.level }}</span>
        </div>
        <div class="account-text">
          <div class="name-row">
            <span class="account-name" :title="userInfo.uname">{{ userInfo.uname }}</span>
            <span v-if="isVip" class="member-badge is-vip" :title="userInfo.vipDueStr ? `有效期至 ${userInfo.vipDueStr}` : ''"><Crown :size="11" />{{ userInfo.vipLabel || '大会员' }}</span>
            <span v-else class="member-badge">普通用户</span>
          </div>
          <div class="account-uid">UID {{ userInfo.mid }}</div>
        </div>
        <div class="account-stat">
          <Coins :size="16" class="coin-icon" />
          <div><div class="stat-label">硬币</div><div class="stat-value">{{ (userInfo.money || 0).toFixed(1) }}</div></div>
        </div>
        <div class="account-stat">
          <Sparkles :size="16" class="quality-icon" />
          <div><div class="stat-label">可下载画质</div><div class="stat-value">{{ isVip ? '最高 8K' : '最高 1080P' }}</div></div>
        </div>
        <button class="btn-icon logout-btn" title="退出登录" aria-label="退出登录" @click="handleLogout"><LogOut :size="15" /></button>
      </section>

      <!-- 一条工具栏：平时用来查找，多选时原位换成对所选视频的操作。 -->
      <div class="toolbar">
        <template v-if="selectionMode">
          <button type="button" class="select-all" role="checkbox" :aria-checked="allSelected ? true : selected.size ? 'mixed' : false" :disabled="!!batchProgress || !selectable.length" @click="toggleAll">
            <span class="check-box" :class="{ checked: selected.size > 0 }" aria-hidden="true">
              <Check v-if="allSelected" :size="12" :stroke-width="3" /><Minus v-else-if="selected.size" :size="12" :stroke-width="3" />
            </span>
            <span>全选</span>
          </button>
          <span class="select-status" role="status">{{ batchProgress ? `正在添加 ${batchProgress.done} / ${batchProgress.total}` : selected.size ? `已选 ${selected.size} 个` : '' }}</span>
          <div class="toolbar-end">
            <div class="quality-select">
              <AppSelect aria-label="清晰度" :model-value="quality" :options="qualityOptions" @change="changeQuality" />
            </div>
            <button class="tool-btn" @click="exitSelection">{{ batchProgress ? '停止' : '取消' }}</button>
            <button class="btn-primary tool-primary" :disabled="!selected.size || !!batchProgress" @click="handleBatchDownload">
              <LoaderCircle v-if="batchProgress" :size="14" class="spinner" /><Download v-else :size="14" /><span>下载</span>
            </button>
          </div>
        </template>
        <template v-else>
          <div class="source-tabs" role="group" aria-label="内容">
            <button class="tab-btn" :class="{ active: source === 'favorites' }" :aria-pressed="source === 'favorites'" @click="switchSource('favorites')">收藏</button>
            <button class="tab-btn" :class="{ active: source === 'history' }" :aria-pressed="source === 'history'" @click="switchSource('history')">历史</button>
          </div>
          <div v-if="source === 'favorites' && folders.length" class="folder-select">
            <AppSelect aria-label="收藏夹" :model-value="selectedFolder" :options="folderOptions" @change="changeFolder" />
          </div>
          <div class="toolbar-end">
            <div class="search-box">
              <Search :size="14" class="search-icon" />
              <input v-model="keyword" type="text" class="search-input" :placeholder="source === 'favorites' ? '搜索收藏' : '搜索历史'" @keyup.enter="submitSearch" />
              <button v-if="keyword" class="search-clear" title="清空" aria-label="清空搜索" @click="keyword = ''; submitSearch()"><X :size="13" /></button>
            </div>
            <div class="quality-select">
              <AppSelect aria-label="清晰度" :model-value="quality" :options="qualityOptions" @change="changeQuality" />
            </div>
            <button class="tool-btn is-icon" :title="viewMode === 'compact' ? '切换到大列表' : '切换到小列表'" :aria-label="viewMode === 'compact' ? '切换到大列表' : '切换到小列表'" @click="emit('update:view-mode', viewMode === 'compact' ? 'comfortable' : 'compact')">
              <LayoutList v-if="viewMode === 'compact'" :size="15" /><List v-else :size="15" />
            </button>
            <button class="tool-btn" :disabled="!selectable.length" @click="selectionMode = true">多选</button>
          </div>
        </template>
      </div>

      <div v-if="items.length" class="video-list" :class="{ 'is-compact': viewMode === 'compact' }">
        <div v-for="item in items" :key="item.key" class="video-row" :class="{ 'is-invalid': item.invalid, 'is-busy': busyKey === item.key || menu?.key === item.key, 'is-selecting': selectionMode && !item.invalid, 'is-selected': selected.has(item.key) }" @click="handleRowClick(item, $event)">
          <button v-if="selectionMode" type="button" class="row-check" role="checkbox" :aria-checked="selected.has(item.key)" :aria-label="`选择 ${item.title}`" :disabled="item.invalid || !!batchProgress">
            <span class="check-box" :class="{ checked: selected.has(item.key) }"><Check v-if="selected.has(item.key)" :size="12" :stroke-width="3" /></span>
          </button>
          <div v-if="viewMode !== 'compact'" class="cover-box">
            <img v-if="item.cover && !item.invalid" :src="thumbnail(item.cover)" class="cover-img" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="" />
            <Film v-else :size="20" />
            <span v-if="item.durationStr && !item.invalid" class="duration-badge">{{ item.durationStr }}</span>
          </div>
          <div class="video-text">
            <div class="video-title" :title="item.title"><span v-if="item.collectionId" class="collection-tag">合集</span>{{ item.title }}</div>
            <div v-if="viewMode === 'compact'" class="video-columns">
              <span class="video-sub" :title="item.subtitle">{{ item.subtitle || partsText(item) }}</span>
              <span class="col-owner" :title="item.owner">{{ item.owner }}</span>
              <span class="col-duration">{{ item.invalid ? '' : item.durationStr }}</span>
              <span class="col-time">{{ formatTime(item.time) }}</span>
            </div>
            <div v-else class="video-meta">
              <span v-if="item.owner" class="video-owner">{{ item.owner }}</span>
              <span v-if="item.time">{{ formatTime(item.time) }}</span>
              <span v-if="item.subtitle" class="video-sub" :title="item.subtitle">{{ item.subtitle }}</span>
              <span v-else-if="item.parts > 1">{{ partsText(item) }}</span>
            </div>
          </div>
          <span v-if="item.invalid && viewMode !== 'compact'" class="invalid-text">已失效</span>
          <span v-if="!item.invalid && addedKeys.has(item.key)" class="added-mark" title="已添加到下载任务"><Check :size="14" /></span>
          <div v-if="!item.invalid && !selectionMode" class="row-actions">
            <button class="btn-secondary small-btn download-btn" :disabled="!!busyKey" @click="handleDownload(item, $event)">
              <LoaderCircle v-if="busyKey === item.key" :size="13" class="spinner" />
              <Download v-else :size="13" />
              <span>下载</span>
            </button>
          </div>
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
    </template>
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

.account-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 12px 14px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: var(--surface-highlight), var(--shadow-sm);
}

.avatar-wrap { position: relative; width: 48px; height: 48px; flex-shrink: 0; }

.account-avatar {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
  box-shadow: 0 0 0 2px var(--border-subtle);
}

.avatar-fallback { display: grid; place-items: center; background: var(--neutral-05); color: var(--text-muted); }

.level-badge {
  position: absolute;
  right: -6px;
  bottom: -3px;
  padding: 1px 5px;
  border: 2px solid var(--bg-card);
  border-radius: 7px;
  background: var(--bili-pink);
  color: #fff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 12px;
}

.account-text { flex: 1; min-width: 0; margin-left: 2px; }
.name-row { display: flex; align-items: center; gap: 8px; }
.account-name { font-size: 15px; font-weight: 600; color: var(--text-primary); }

.member-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--neutral-06);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 16px;
}

.member-badge.is-vip { background: rgba(245, 158, 11, 0.14); color: var(--vip-gold); font-weight: 600; }

.account-uid {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.account-stat {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding: 2px 6px 2px 18px;
  border-left: 1px solid var(--border-subtle);
}

.coin-icon { color: var(--vip-gold); }
.quality-icon { color: var(--bili-pink); }
.stat-label { font-size: 11px; color: var(--text-muted); }

.stat-value {
  margin-top: 1px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.logout-btn { flex-shrink: 0; color: var(--text-muted); }

.account-name,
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

/* Every control on this row shares one height, radius and text size, and only
   the fields that hold a value carry a fill. Stays reachable while scrolling. */
.toolbar {
  --control-height: 32px;
  --control-radius: 9px;
  position: sticky;
  top: -12px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 56px;
  background: var(--bg-app);
}

.toolbar-end { display: flex; align-items: center; gap: 4px; min-width: 0; margin-left: auto; }

.tool-btn,
.tool-primary {
  height: var(--control-height);
  padding: 0 12px;
  border-radius: var(--control-radius);
  font-size: 12.5px;
  flex-shrink: 0;
}

.tool-btn { background: transparent; color: var(--text-secondary); }
.tool-btn.is-icon { width: var(--control-height); padding: 0; margin-left: 4px; }
.tool-btn:hover:not(:disabled), .tool-btn:focus-visible { background: var(--neutral-06); color: var(--text-primary); }
.tool-primary { min-width: 84px; margin-left: 4px; box-shadow: none; }
.tool-primary:hover { box-shadow: none; }
.toolbar button:disabled { opacity: 0.4; cursor: default; }

/* Lines up with the checkboxes of the rows below. */
.select-all { height: var(--control-height); gap: 14px; padding: 0 6px 0 15px; background: transparent; color: var(--text-primary); font-size: 12.5px; }
.select-status { font-size: 12.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; }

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

.source-tabs {
  display: inline-flex;
  flex-shrink: 0;
  height: var(--control-height);
  padding: 3px;
  background: var(--neutral-06);
  border-radius: var(--control-radius);
}

.tab-btn {
  height: 100%;
  padding: 0 14px;
  font-size: 12.5px;
  background: transparent;
  color: var(--text-secondary);
  border-radius: 6px;
}

.tab-btn:hover:not(.active) { color: var(--text-primary); }

.tab-btn.active {
  background: var(--segmented-active-bg);
  color: var(--text-primary);
  box-shadow: var(--segmented-active-shadow);
}

.folder-select { min-width: 0; max-width: 240px; }
.quality-select { flex-shrink: 0; margin-left: 4px; }

:is(.folder-select, .quality-select) :deep(.app-select-trigger) {
  height: var(--control-height);
  padding: 0 10px;
  gap: 6px;
  background: transparent;
  border-color: transparent;
  border-radius: var(--control-radius);
  box-shadow: none;
}

:is(.folder-select, .quality-select) :deep(.app-select-trigger:hover),
:is(.folder-select, .quality-select) :deep(.app-select-trigger.open),
:is(.folder-select, .quality-select) :deep(.app-select-trigger:focus-visible) { background: var(--neutral-06); }
.folder-select :deep(.trigger-badge) { padding: 0; background: none; font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }

.search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 0 1 200px;
  min-width: 120px;
  height: var(--control-height);
  padding: 0 8px 0 11px;
  background: var(--neutral-06);
  border-radius: var(--control-radius);
  transition: box-shadow var(--transition-fast);
}

.search-box:focus-within { box-shadow: inset 0 0 0 1px var(--neutral-25); }
.search-icon { color: var(--text-muted); flex-shrink: 0; }

.search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  background: transparent;
  border: none;
  font-size: 12.5px;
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
  margin-right: 7px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--episode-selected-bg);
  color: var(--bili-pink);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
  vertical-align: 1px;
}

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

/* Buttons keep their space, so revealing them never moves the text. */
.row-actions {
  opacity: 0;
  transition: opacity var(--transition-fast);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.video-row { position: relative; }
.video-row:hover .row-actions,
.video-row:focus-within .row-actions,
.video-row.is-busy .row-actions { opacity: 1; }

.added-mark {
  position: absolute;
  right: 16px;
  display: grid;
  color: var(--success);
  transition: opacity var(--transition-fast);
}
.video-row:not(.is-selecting):hover .added-mark,
.video-row:not(.is-selecting):focus-within .added-mark { opacity: 0; }

.download-btn { min-width: 72px; }
.row-actions button:disabled { opacity: 0.6; cursor: default; }

.video-list:not(.is-compact) .is-selecting:has(.added-mark) .video-text { margin-right: 28px; }

/* One line per video. The buttons cover the columns while a row is hovered. */
.is-compact .video-row { height: 38px; padding: 0 38px 0 14px; }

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
.is-compact .added-mark { right: 12px; }

.is-compact .row-actions {
  position: absolute;
  inset: 0 0 0 auto;
  justify-content: flex-end;
  width: 122px; /* The whole time column, never half of it. */
  padding: 0 12px;
  background: var(--bg-card-hover);
}

.is-compact .row-actions .small-btn { height: 26px; }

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
