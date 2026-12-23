<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import confetti from 'canvas-confetti'
import { AlertTriangle, Trash2, X } from 'lucide-vue-next'
import Sidebar from './components/Sidebar.vue'
import Header from './components/Header.vue'
import QuickParse from './components/QuickParse.vue'
import DownloadQueue from './components/DownloadQueue.vue'
import HistoryList from './components/HistoryList.vue'
import { getCollectionVideoParts } from './utils/collection-parts-cache'
import type { DownloadRange } from './utils/library-download'
import AccountView from './components/AccountView.vue'
import SettingsView from './components/SettingsView.vue'
import EpisodeSelectorModal from './components/EpisodeSelectorModal.vue'
import CollectionSelectorModal from './components/CollectionSelectorModal.vue'
import LoginModal from './components/LoginModal.vue'
import Toast, { ToastItem } from './components/Toast.vue'

import { bilibili, downloader, config, updater } from '../wailsjs/go/models'
import {
  GetTasks,
  GetSettings,
  GetUserInfo,
  GetCachedUserInfo,
  AddDownloadTasks,
  ParseURL,
  PauseTask,
  ResumeTask,
  CancelTask,
  DeleteTask,
  PauseAllTasks,
  ResumeAllTasks,
  ReorderTasks,
  PrioritizeTasks,
  ClearCompletedTasks,
  OpenDirectory,
  OpenFile,
  ReadClipboard,
  CheckLicense,
  ActivateLicense,
  GetUpdateState
} from '../wailsjs/go/main/App'
import { EventsOn, EventsEmit } from '../wailsjs/runtime/runtime'
import { theme, normalizeTheme } from './theme'
import { readStartupAccount } from './startup-account'
import { mergeTaskSnapshots, moveQueueTasks, orderedQueueTasks, type QueueMoveAction } from './utils/task-queue'
import { clearEpisodePlaybackCache } from './utils/episode-playback'

// State
const activeTab = ref<'parse' | 'queue' | 'history' | 'settings' | 'account'>('parse')
const accountOpened = ref(false) // 首次打开视频检索时才加载
const tasks = ref<downloader.DownloadTask[]>([])
const unreadCompletedCount = ref(0)
const userInfo = ref<bilibili.UserInfo | null>(readStartupAccount())
const userInfoLoading = ref(userInfo.value === null)
const userInfoError = ref(false)
const userInfoRefreshing = ref(false)
let userInfoRequest = 0
const settings = ref<config.Settings>({
  downloadDir: '',
  defaultQuality: 'highest',
  defaultCodec: 'auto',
  maxConcurrent: 3,
  threadsPerTask: 4,
  downloadLimitKB: 0,
  autoMerge: true,
  deleteTempFiles: true,
  autoClipboard: true,
  fileNameTemplate: '{title} - {part}',
  theme: 'dark'
})
const updateState = ref<updater.State>({revision: 0, checked: false, autoCheck: true, currentVersion: '', version: '', notes: '', phase: 'idle', error: '', downloaded: 0, total: 0, hasUpdate: false})
function receiveUpdateState(state: updater.State) {
  if (state.revision >= updateState.value.revision) updateState.value = state
}
let stopUpdateEvents: (() => void) | null = null
const licenseChecking = ref(true)
const isLicensed = ref(false)
const licenseKey = ref('')
const licenseMessage = ref('')
const licenseStatus = ref<any>(null)
const isActivating = ref(false)
const activationCooldown = ref(0)
let activationCooldownTimer: ReturnType<typeof setInterval> | null = null
let appInitialized = false

// Modals
const showLoginModal = ref(false)
const showEpisodeModal = ref(false)
const batchSubmitting = ref(false)
const batchRequest = ref<downloader.DownloadRequest | null>(null)
const batchError = ref('')
const activeEpisodeDetail = ref<bilibili.VideoDetail | null>(null)
const activeEpisodeLinkVersion = ref<number | null>(null)
const activeEpisodeQuality = ref('highest')
const activeEpisodeCodec = ref('auto')

// Missing File Modal
const showMissingFileModal = ref(false)
const missingFileTask = ref<downloader.DownloadTask | null>(null)

// Toasts
const toasts = ref<ToastItem[]>([])

// QuickParse ref
const quickParseRef = ref<any>(null)

// 剪贴板自动感应与解析
let clipboardTimer: any = null
let lastParsedClipboardText = ''
let isCheckingClipboard = false

async function checkAndAutoParseClipboard() {
  if (!settings.value.autoClipboard || isCheckingClipboard) return
  isCheckingClipboard = true
  try {
    const text = (await ReadClipboard())?.trim()
    if (!text || text === lastParsedClipboardText) return

    // 判断是否包含 B站 特征
    const isBili = /(bilibili\.com|b23\.tv|BV1[a-zA-Z0-9]{9}|av\d+|ep\d+|ss\d+)/i.test(text)
    if (isBili) {
      activeTab.value = 'parse'
      await nextTick()
      if (quickParseRef.value?.setAndParse) {
        lastParsedClipboardText = text
        quickParseRef.value.setAndParse(text)
        showToast(`检测到剪贴板链接，已自动填入解析: ${text.substring(0, 32)}...`, 'info')
      }
    }
  } catch (e) {
    // ignore
  } finally {
    isCheckingClipboard = false
  }
}

// 轮询与事件监听
let taskTimer: any = null

async function loadCachedUserInfo() {
  const request = userInfoRequest
  try {
    const user = await GetCachedUserInfo()
    if (request !== userInfoRequest) return
    userInfo.value = user
    userInfoLoading.value = userInfo.value === null
  } catch (err) {
    console.error('读取本地账号资料失败:', err)
  }
}

async function refreshUserInfo() {
  const request = ++userInfoRequest
  userInfoRefreshing.value = true
  userInfoLoading.value = userInfo.value === null
  userInfoError.value = false
  try {
    const user = await GetUserInfo()
    if (request !== userInfoRequest) return
    if (!user) throw new Error('账号信息为空')
    if (userInfo.value?.isLogin && !user.isLogin) {
      showToast('Cookie 已失效，请重新登录哔哩哔哩账号', 'error')
    }
    userInfo.value = user
  } catch (err) {
    if (request !== userInfoRequest) return
    // An unavailable service is not proof of logout. Keep a cached profile,
    // or offer retry if this account has no locally known profile yet.
    userInfoError.value = userInfo.value === null
    console.error('加载用户信息失败:', err)
  } finally {
    if (request === userInfoRequest) {
      userInfoLoading.value = false
      userInfoRefreshing.value = false
    }
  }
}

async function initializeAuthorizedApp() {
  if (appInitialized) return
  appInitialized = true

  // Subscribe first so a task starting during the initial read cannot be lost
  // or replaced by an older status from the RPC snapshot.
  let loadingTasks = true
  const initialUpdates = new Map<string, downloader.DownloadTask>()
  EventsOn('task:update', (updatedTask: downloader.DownloadTask) => {
    if (loadingTasks) initialUpdates.set(updatedTask.id, updatedTask)
    const idx = tasks.value.findIndex(t => t.id === updatedTask.id)
    if (idx !== -1) {
      tasks.value[idx] = updatedTask
    } else {
      tasks.value.unshift(updatedTask)
    }
  })
  EventsOn('task:batch-update', (addedTasks: downloader.DownloadTask[]) => {
    if (loadingTasks) {
      for (const task of addedTasks) initialUpdates.set(task.id, task)
    }
    tasks.value = mergeTaskSnapshots(tasks.value, addedTasks)
  })

  EventsOn('task:completed', (completedTask: downloader.DownloadTask) => {
    const idx = tasks.value.findIndex(t => t.id === completedTask.id)
    if (idx !== -1) {
      tasks.value[idx] = completedTask
    }
    if (activeTab.value !== 'history') {
      unreadCompletedCount.value++
    }
    showToast(`下载完成: ${completedTask.title}`, 'success')
    triggerConfetti()
  })

  EventsOn('task:error', (errorTask: downloader.DownloadTask) => {
    const idx = tasks.value.findIndex(t => t.id === errorTask.id)
    if (idx !== -1) {
      tasks.value[idx] = errorTask
    }
    showToast(`下载出错: ${errorTask.title} (${errorTask.errorMsg})`, 'error')
  })

  try {
    const tList = await GetTasks()
    if (tList) tasks.value = mergeTaskSnapshots(tList, [...initialUpdates.values()])
  } catch (err) {
    console.error('加载任务列表失败:', err)
  } finally {
    loadingTasks = false
    initialUpdates.clear()
  }

  // 5. 监听窗口重新聚焦与唤醒事件，用户复制链接切回软件时毫秒级自动感应，杜绝后台无谓轮询触发系统隐私告警
  window.addEventListener('focus', checkAndAutoParseClipboard)
  EventsOn('app:wakeup', checkAndAutoParseClipboard)
  nextTick(checkAndAutoParseClipboard)
}

function friendlyLicenseMessage(message: string) {
  if (!message) return '激活失败，请检查激活码后重试'
  if (message.includes('cannot connect') || message.includes('unreachable') || message.includes('timeout')) {
    return '暂时无法连接激活服务器，请检查网络后重试'
  }
  if (message.includes('invalid license') || message.includes('卡密不存在')) {
    return '激活码无效，请检查是否输入正确'
  }
  return message
}

function setLicenseMessage(message: string) {
  if (activationCooldownTimer) clearInterval(activationCooldownTimer)
  activationCooldownTimer = null
  activationCooldown.value = 0
  const text = friendlyLicenseMessage(message)
  licenseMessage.value = text
  const match = text.match(/(\d+)\s*秒后/)
  if (!match || !/请求过于频繁|安全保护/.test(text)) return
  const seconds = Number(match[1])
  if (seconds <= 0) return
  const deadline = Date.now() + seconds * 1000
  activationCooldown.value = seconds
  activationCooldownTimer = setInterval(() => {
    activationCooldown.value = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
    if (activationCooldown.value > 0) {
      licenseMessage.value = text.replace(/\d+\s*秒后/, `${activationCooldown.value} 秒后`)
    } else {
      clearInterval(activationCooldownTimer!)
      activationCooldownTimer = null
      licenseMessage.value = '等待时间已结束，可以重新激活'
    }
  }, 250)
}

async function checkLicense() {
  licenseChecking.value = true
  try {
    const result: any = await CheckLicense(false)
    isLicensed.value = !!result?.success
    licenseStatus.value = result?.data || null
    if (result?.success) licenseMessage.value = ''
    else setLicenseMessage(result?.message || '')
  } catch (err: any) {
    isLicensed.value = false
    setLicenseMessage(err?.message || String(err))
  } finally {
    licenseChecking.value = false
    // Select the real first page before showing the window. This check is local;
    // hidden WebViews need no animation frames or account/network initialization.
    await nextTick()
    EventsEmit('app:ready')
  }
  if (isLicensed.value) await initializeAuthorizedApp()
}

async function activateLicense() {
  const key = licenseKey.value.trim()
  if (!key || isActivating.value || activationCooldown.value > 0) return
  isActivating.value = true
  licenseMessage.value = ''
  try {
    const result: any = await ActivateLicense(key)
    if (!result?.success) {
      setLicenseMessage(result?.message || '')
      return
    }
    isLicensed.value = true
    licenseStatus.value = result?.data || null
    licenseKey.value = ''
    await initializeAuthorizedApp()
  } catch (err: any) {
    setLicenseMessage(err?.message || String(err))
  } finally {
    isActivating.value = false
  }
}

async function loadSettings() {
  const s = await GetSettings()
  if (s) {
    settings.value = s
    theme.value = normalizeTheme(s.theme)
  }
}

function handleThemeChanged(value: string) {
  settings.value.theme = value
  theme.value = normalizeTheme(value)
}

function handleSettingsSaved(s: config.Settings) {
  settings.value = { ...s }
  theme.value = normalizeTheme(s.theme)
}

onMounted(async () => {
  // Subscribe before requesting a snapshot; a later response must not replace
  // newer live progress. Update checking never opens a toast or modal.
  let receivedUpdate = false
  stopUpdateEvents = EventsOn('update:state', (state: updater.State) => { receivedUpdate = true; receiveUpdateState(state) })
  void GetUpdateState().then(state => { if (!receivedUpdate) updateState.value = state }).catch(() => {})
  // Start both local reads immediately. The initial HTML already supplies a
  // profile in packaged builds; the IPC read also supports development builds.
  const cachedAccount = userInfo.value === null ? loadCachedUserInfo() : Promise.resolve()
  const appearance = loadSettings().catch(err => console.error('加载外观设置失败:', err))
  // Old installations without a profile should not queue their first network
  // request behind settings or licensing. Existing accounts stay visible.
  void cachedAccount.then(() => refreshUserInfo())
  await Promise.all([appearance, cachedAccount])
  await checkLicense()
})

onUnmounted(() => {
  stopUpdateEvents?.()
  if (clipboardTimer) clearInterval(clipboardTimer)
  if (activationCooldownTimer) clearInterval(activationCooldownTimer)
  window.removeEventListener('focus', checkAndAutoParseClipboard)
})

function triggerConfetti() {
  try {
    confetti({
      particleCount: 50,
      spread: 60,
      origin: { y: 0.8 },
      colors: ['#FB7299', '#00AEEC', '#10B981', '#F59E0B']
    })
  } catch (e) {}
}

function handleClipboardAction(url: string, toastId: string) {
  closeToast(toastId)
  activeTab.value = 'parse'
  if (quickParseRef.value?.setAndParse) {
    quickParseRef.value.setAndParse(url)
  }
}

function showToast(message: string, type: 'success' | 'error' | 'info' = 'info') {
  const id = Math.random().toString()
  toasts.value.push({ id, message, type })
  setTimeout(() => {
    closeToast(id)
  }, 3500)
}

function closeToast(id: string) {
  toasts.value = toasts.value.filter(t => t.id !== id)
}

// Tab 切换
function handleTabChange(tab: string) {
  activeTab.value = tab as any
  if (tab === 'history') {
    unreadCompletedCount.value = 0
  }
  if (tab === 'account') {
    accountOpened.value = true
    if (userInfoError.value) void refreshUserInfo()
  }
}

// 计算活跃任务数与总速度
const activeTasks = computed(() => {
  return tasks.value.filter(t => t.status === 'downloading' || t.status === 'merging')
})

const completedTasks = computed(() => {
  return tasks.value.filter(t => t.status === 'completed')
})

const totalSpeedStr = computed(() => {
  let totalBps = 0
  tasks.value.forEach(t => {
    if (t.status === 'downloading') totalBps += (t.speed || 0)
  })
  if (totalBps <= 0) return '0 KB/s'
  const unit = 1024
  if (totalBps < unit) return totalBps + ' B/s'
  const exp = Math.floor(Math.log(totalBps) / Math.log(unit))
  const size = totalBps / Math.pow(unit, exp)
  return size.toFixed(1) + ' ' + 'KMGTPE'[exp - 1] + 'B/s'
})

const currentTabTitle = computed(() => {
  switch (activeTab.value) {
    case 'parse': return '视频解析与下载'
    case 'queue': return '下载任务队列'
    case 'history': return '已完成下载历史'
    case 'settings': return '偏好设置'
    case 'account': return '视频检索'
    default: return '哔哩下载器专业版'
  }
})

// 选集模态框交互
const activeEpisodeVideo = ref('') // 合集里要直接展开分集的视频
function handleOpenEpisodes(detail: bilibili.VideoDetail, quality: string, codec: string, linkVersion: number) {
  activeEpisodeVideo.value = ''
  if (activeEpisodeLinkVersion.value !== linkVersion) {
    activeEpisodeLinkVersion.value = linkVersion
    handleEpisodeFormatChange(quality, codec)
  }
  activeEpisodeDetail.value = detail
  showEpisodeModal.value = true
}

function handleEpisodeFormatChange(quality: string, codec: string) {
  activeEpisodeQuality.value = quality
  activeEpisodeCodec.value = codec
}

function queueEpisode(
  detail: bilibili.VideoDetail,
  ep: bilibili.EpisodeInfo,
  quality: string,
  codec: string
) {
  const req: any = {
    bvid: ep.bvid || detail.bvid,
    aid: ep.aid || detail.aid,
    epid: ep.epid || 0,
    title: detail.collectionTitle || detail.title,
    cover: ep.cover || detail.cover,
    sourcePage: ep.page || 1,
    isBangumi: detail.type === 'bangumi',
    isCheese: detail.type === 'cheese',
    ssid: detail.seasonId || 0,
    targetQuality: quality,
    targetCodec: codec,
    episodes: [ep.cid],
  }
  return AddDownloadTasks(req)
}

// 单集快速下载
async function handleQuickDownloadSingle(
  detail: bilibili.VideoDetail,
  ep: bilibili.EpisodeInfo,
  quality: string,
  codec: string
) {
  try {
    showDownloadResults(await queueEpisode(detail, ep, quality, codec) || [])
  } catch (err: any) {
    showToast('添加任务失败: ' + (err?.message || err), 'error')
  }
}

// 收藏和历史沿用链接解析流程，由账号页汇报结果。
async function queueLibraryVideo(detail: bilibili.VideoDetail, range: DownloadRange, quality: string): Promise<{ tasks: downloader.DownloadTask[], skipped: number }> {
  const codec = settings.value.defaultCodec || 'auto'
  const linked = detail.hasLinkedEpisode ? detail.episodes[(detail.defaultPage || 1) - 1] : undefined
  if (!linked) throw new Error('没有找到对应的单集')
  if (range === 'one') return { tasks: await queueEpisode(detail, linked, quality, codec) || [], skipped: 0 }
  if (!detail.collectionId) {
    return { tasks: await AddDownloadTasks(episodeRequest(detail, detail.episodes.map(ep => ep.cid), quality, codec)) || [], skipped: 0 }
  }
  // 合集里的视频各自可能有多个分P；个别读不到的跳过，不影响其余视频。
  const groups = await Promise.allSettled((range === 'all' ? detail.episodes : [linked])
    .map(async ep => detail.collectionVideos?.[ep.bvid] || getCollectionVideoParts(ep)))
  const videos = groups.flatMap(group => group.status === 'fulfilled' ? [group.value] : [])
  if (!videos.length) throw new Error('读取分P失败，请稍后重试')
  const cids = videos.flatMap(video => video.parts.map(part => part.cid))
  const tasks = await AddDownloadTasks(episodeRequest(detail, cids, quality, codec, videos.map(video => video.bvid))) || []
  return { tasks, skipped: groups.length - videos.length }
}

// 负数版本号与解析页的链接版本互不重复，避免沿用另一条链接的画质选择。
let librarySelection = 0
function openLibrarySelector(detail: bilibili.VideoDetail, quality: string, video = '') {
  handleOpenEpisodes(detail, quality, settings.value.defaultCodec || 'auto', --librarySelection)
  activeEpisodeVideo.value = video
}

function episodeRequest(detail: bilibili.VideoDetail, cids: number[], quality: string, codec: string, nestedVideos?: string[], expectedQualities?: Record<number, number>): any {
  return {
    bvid: detail.bvid,
    aid: detail.aid,
    epid: detail.episodes?.find(ep => ep.epid > 0)?.epid || 0,
    title: detail.collectionTitle || detail.title,
    cover: detail.cover,
    sourcePage: detail.episodes[(detail.defaultPage || 1) - 1]?.page || 1,
    isBangumi: detail.type === 'bangumi',
    isCheese: detail.type === 'cheese',
    ssid: detail.seasonId || 0,
    targetQuality: quality,
    targetCodec: codec,
    episodes: cids,
    nestedVideos: nestedVideos || [],
    expectedQualities,
  }
}

// 批量提交分集下载
function handleEpisodeBatchSubmit(selectedCids: number[], quality: string, codec: string, nestedVideos?: string[], expectedQualities?: Record<number, number>) {
  if (!activeEpisodeDetail.value || selectedCids.length === 0 || batchSubmitting.value) return
  const detail = activeEpisodeDetail.value
  const req = episodeRequest(detail, selectedCids, quality, codec, nestedVideos, expectedQualities)
  showEpisodeModal.value = false
  // 账号页的列表自己显示下载状态，不必离开。
  if (activeTab.value !== 'account') activeTab.value = 'queue'
  void enqueueEpisodeBatch(req)
}

async function enqueueEpisodeBatch(req: downloader.DownloadRequest) {
  if (batchSubmitting.value) return
  batchRequest.value = req
  batchError.value = ''
  batchSubmitting.value = true
  try {
    const added = await AddDownloadTasks(req)
    batchRequest.value = null
    showDownloadResults(added || [], false)
  } catch (err: any) {
    batchError.value = err?.message || String(err)
    if (activeTab.value !== 'queue') showToast('批量添加任务失败：' + batchError.value, 'error')
  } finally {
    batchSubmitting.value = false
  }
}

function showDownloadResults(results: downloader.DownloadTask[], navigate = true) {
  if (results.length === 0) return
  // The queue events may already have delivered a newer worker status.
  const existing = new Set(tasks.value.map(task => task.id))
  const unseen = results.filter(task => !existing.has(task.id))
  if (unseen.length) tasks.value = mergeTaskSnapshots(tasks.value, unseen)
  const completed = results.filter(t => t.status === 'completed').length
  const pending = results.length - completed
  if (pending === 0) {
    showToast('已下载，文件已存在，可在下载历史中播放', 'success')
    if (navigate) activeTab.value = 'history'
  } else {
    const videos = new Set(results.filter(t => t.status !== 'completed').map(t => t.bvid || t.epid)).size
    showToast(videos < pending ? `${videos} 个视频在下载队列中，共 ${pending} 个文件` : completed > 0
      ? `${pending} 个任务在下载队列中，${completed} 个已下载`
      : `${pending} 个任务已在下载队列中`, 'success')
    if (navigate) activeTab.value = 'queue'
  }
}

// 队列操作
async function onPauseTask(id: string) {
  try {
    await PauseTask(id)
  } catch (err: any) {
    showToast('暂停失败: ' + (err?.message || err), 'error')
  }
}

async function onResumeTask(id: string) {
  try {
    await ResumeTask(id)
  } catch (err: any) {
    showToast('继续失败: ' + (err?.message || err), 'error')
  }
}

async function onCancelTask(id: string) {
  try {
    await CancelTask(id)
  } catch (err: any) {
    showToast('取消失败: ' + (err?.message || err), 'error')
  }
}

async function onDeleteTask(id: string, deleteFile: boolean = false) {
  try {
    await DeleteTask(id, deleteFile)
    tasks.value = tasks.value.filter(t => t.id !== id)
    showToast(deleteFile ? '已删除记录及本地文件' : '已清除该记录', 'info')
  } catch (e: any) {
    showToast('删除失败: ' + (e?.message || e), 'error')
  }
}

async function confirmMissingFileClean() {
  if (!missingFileTask.value) return
  const id = missingFileTask.value.id
  try {
    await DeleteTask(id, false)
    tasks.value = tasks.value.filter(t => t.id !== id)
    showToast('已从已完成列表中清除该条记录', 'info')
  } catch (e: any) {
    showToast('清除记录失败: ' + (e?.message || e), 'error')
  } finally {
    showMissingFileModal.value = false
    missingFileTask.value = null
  }
}

const queueAllAction = ref<'pause' | 'resume' | null>(null)

async function runAllQueueAction(kind: 'pause' | 'resume') {
  if (queueBatchBusy.value) return
  queueBatchBusy.value = true
  queueAllAction.value = kind
  try {
    await (kind === 'pause' ? PauseAllTasks() : ResumeAllTasks())
  } catch (err: any) {
    const operation = kind === 'pause' ? '全部暂停' : '全部继续'
    showToast(`${operation}失败：${err?.message || err}`, 'error')
  } finally {
    queueAllAction.value = null
    queueBatchBusy.value = false
  }
}

const queueBatchBusy = ref(false)

function readSavedListViewMode(): 'comfortable' | 'compact' {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('bbdown-list-view') === 'compact'
      ? 'compact'
      : 'comfortable'
  } catch {
    return 'comfortable'
  }
}

const listViewMode = ref<'comfortable' | 'compact'>(readSavedListViewMode())

function setListViewMode(mode: 'comfortable' | 'compact') {
  listViewMode.value = mode
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem('bbdown-list-view', mode)
  } catch {
    // ignore storage errors
  }
}

async function runBatchQueueAction(
  ids: string[],
  action: (id: string) => Promise<void>
): Promise<{ succeeded: string[]; failed: number; lastError: string }> {
  if (queueBatchBusy.value || ids.length === 0) {
    return { succeeded: [], failed: 0, lastError: '' }
  }
  queueBatchBusy.value = true
  const succeeded: string[] = []
  let failed = 0
  let lastError = ''
  try {
    for (const id of ids) {
      try {
        await action(id)
        succeeded.push(id)
      } catch (err: any) {
        failed++
        lastError = err?.message || String(err)
      }
    }
  } finally {
    queueBatchBusy.value = false
  }
  return { succeeded, failed, lastError }
}

async function onBatchPauseTasks(ids: string[]) {
  const { succeeded, failed, lastError } = await runBatchQueueAction(ids, PauseTask)
  if (failed === 0 && succeeded.length > 0) {
    showToast(`已暂停 ${succeeded.length} 个任务`, 'info')
  } else if (failed > 0 && succeeded.length > 0) {
    showToast(`已暂停 ${succeeded.length} 个任务，${failed} 个失败: ${lastError}`, 'error')
  } else if (failed > 0) {
    showToast('批量暂停失败: ' + lastError, 'error')
  }
}

async function onBatchResumeTasks(ids: string[]) {
  const { succeeded, failed, lastError } = await runBatchQueueAction(ids, ResumeTask)
  if (failed === 0 && succeeded.length > 0) {
    showToast(`已继续 ${succeeded.length} 个任务`, 'info')
  } else if (failed > 0 && succeeded.length > 0) {
    showToast(`已继续 ${succeeded.length} 个任务，${failed} 个失败: ${lastError}`, 'error')
  } else if (failed > 0) {
    showToast('批量继续失败: ' + lastError, 'error')
  }
}

async function onMoveQueueTasks(ids: string[], action: QueueMoveAction) {
  if (queueBatchBusy.value || !ids.length) return
  const next = moveQueueTasks(tasks.value, ids, action)
  if (next === tasks.value) return
  const orderedIds = orderedQueueTasks(next).map(t => t.id)
  // The backend publishes task updates after it saves the new order.
  queueBatchBusy.value = true
  try {
    await ReorderTasks(orderedIds)
  } catch (err: any) {
    showToast('调整队列顺序失败: ' + (err?.message || err), 'error')
  } finally {
    queueBatchBusy.value = false
  }
}

async function onPrioritizeQueueTasks(ids: string[]) {
  if (queueBatchBusy.value || !ids.length) return
  queueBatchBusy.value = true
  try {
    await PrioritizeTasks(ids)
    showToast(ids.length > 1 ? `已将 ${ids.length} 个任务置顶优先` : '已将该任务置顶优先', 'info')
  } catch (err: any) {
    showToast('置顶优先失败: ' + (err?.message || err), 'error')
  } finally {
    queueBatchBusy.value = false
  }
}

async function onBatchDeleteTasks(ids: string[]) {
  const { succeeded, failed, lastError } = await runBatchQueueAction(ids, id => DeleteTask(id, false))
  if (succeeded.length > 0) {
    const removed = new Set(succeeded)
    tasks.value = tasks.value.filter(t => !removed.has(t.id))
  }
  if (failed === 0 && succeeded.length > 0) {
    showToast(`已移除 ${succeeded.length} 个任务`, 'info')
  } else if (failed > 0 && succeeded.length > 0) {
    showToast(`已移除 ${succeeded.length} 个任务，${failed} 个失败: ${lastError}`, 'error')
  } else if (failed > 0) {
    showToast('批量移除失败: ' + lastError, 'error')
  }
}

// 先移除排队的，再停下正在下载的，免得空出的位置又开始下一个
async function cancelLibraryTasks(ids: string[]) {
  const wanted = new Set(ids)
  const list = tasks.value.filter(t => wanted.has(t.id) && t.status !== 'completed')
  const working = (t: downloader.DownloadTask) => Number(t.status === 'downloading' || t.status === 'merging')
  list.sort((a, b) => working(a) - working(b))
  if (list.length === 1) {
    try {
      await DeleteTask(list[0].id, false)
      tasks.value = tasks.value.filter(t => t.id !== list[0].id)
    } catch (err: any) {
      showToast('取消失败: ' + (err?.message || err), 'error')
    }
  } else if (list.length) await onBatchDeleteTasks(list.map(t => t.id))
}

async function onBatchDeleteHistory(ids: string[], deleteFiles: boolean) {
  const { succeeded, failed, lastError } = await runBatchQueueAction(ids, id => DeleteTask(id, deleteFiles))
  if (succeeded.length > 0) {
    const removed = new Set(succeeded)
    tasks.value = tasks.value.filter(t => !removed.has(t.id))
  }
  if (failed === 0 && succeeded.length > 0) {
    showToast(deleteFiles ? `已删除 ${succeeded.length} 条记录及本地文件` : `已移除 ${succeeded.length} 条记录`, 'info')
  } else if (failed > 0 && succeeded.length > 0) {
    showToast(`已处理 ${succeeded.length} 条记录，${failed} 条失败: ${lastError}`, 'error')
  } else if (failed > 0) {
    showToast('批量删除失败: ' + lastError, 'error')
  }
}

async function onClearCompleted(deleteFiles: boolean = false) {
  try {
    await ClearCompletedTasks(deleteFiles)
    tasks.value = tasks.value.filter(t => t.status !== 'completed' && t.status !== 'cancelled')
    showToast(deleteFiles ? '已清空记录并删除本地文件' : '已清空完成记录', 'info')
  } catch (e: any) {
    showToast('清空失败: ' + (e?.message || e), 'error')
  }
}

async function onOpenDir(path: string) {
  try {
    await OpenDirectory(path)
  } catch (e: any) {
    showToast('打开目录失败: ' + e.message, 'error')
  }
}

async function onOpenFile(path: string, task?: downloader.DownloadTask) {
  try {
    await OpenFile(path)
  } catch (e: any) {
    const msg = String(e?.message || e || '')
    if (task && (msg.includes('FILE_NOT_FOUND') || msg.includes('不存在') || msg.includes('系统找不到指定的文件'))) {
      missingFileTask.value = task
      showMissingFileModal.value = true
      return
    }
    showToast('打开文件失败: ' + (e?.message || e), 'error')
  }
}

function handleLoginSuccess(u: bilibili.UserInfo) {
  clearEpisodePlaybackCache()
  userInfoRequest++
  userInfoRefreshing.value = false
  userInfo.value = u
  userInfoLoading.value = false
  userInfoError.value = false
  showToast(`登录成功: ${u.uname || 'B站用户'}`, 'success')
}

function handleLogoutSuccess() {
  clearEpisodePlaybackCache()
  userInfoRequest++
  userInfoRefreshing.value = false
  userInfo.value = null
  userInfoLoading.value = false
  userInfoError.value = false
  showToast('已退出登录', 'info')
}

function handleLicenseDeactivated(key: string) {
  licenseKey.value = key
  isLicensed.value = false
  licenseStatus.value = null
  licenseMessage.value = '本机已解绑'
  activeTab.value = 'parse'
}
</script>

<template>
  <div v-if="isLicensed" class="app-layout">
    <!-- Left Navigation Sidebar -->
    <Sidebar
      :active-tab="activeTab"
      :user-info="userInfo"
      :user-info-loading="userInfoLoading"
      :user-info-error="userInfoError"
      :user-info-refreshing="userInfoRefreshing"
      :active-task-count="activeTasks.length"
      :completed-task-count="unreadCompletedCount"
      :has-update="updateState.hasUpdate"
      @change-tab="handleTabChange"
      @open-login="showLoginModal = true"
      @retry-account="refreshUserInfo"
    />

    <!-- Main Content Area -->
    <div class="main-wrapper">
      <Header
        :title="currentTabTitle"
        :total-speed-str="totalSpeedStr"
        :auto-clipboard="settings.autoClipboard"
        @open-dir="onOpenDir(settings.downloadDir)"
      />

      <main class="page-content">
        <!-- View 1: Quick Parse -->
        <div v-show="activeTab === 'parse'" class="tab-view">
          <QuickParse
            ref="quickParseRef"
            :default-quality="settings.defaultQuality"
            :default-codec="settings.defaultCodec"
            :user-info="userInfo"
            :user-info-loading="userInfoLoading"
            :user-info-error="userInfoError"
            @open-episodes="handleOpenEpisodes"
            @quick-download-single="handleQuickDownloadSingle"
            @show-toast="showToast"
            @open-login="showLoginModal = true"
          />
        </div>

        <!-- View 2: Download Queue -->
        <div v-show="activeTab === 'queue'" class="tab-view">
          <div v-if="batchRequest" class="queue-admission" role="status">
            <span>{{ batchError ? '添加任务失败：' + batchError : `正在添加 ${batchRequest.episodes.length} 个任务…` }}</span>
            <button v-if="batchError" class="btn-secondary" @click="enqueueEpisodeBatch(batchRequest)">重试添加</button>
            <button v-if="batchError" class="btn-secondary" @click="batchRequest = null">关闭</button>
          </div>
          <DownloadQueue
            :tasks="tasks"
            :batch-busy="queueBatchBusy"
            :all-action="queueAllAction"
            :view-mode="listViewMode"
            @update:view-mode="setListViewMode"
            @open-login="showLoginModal = true"
            @pause-task="onPauseTask"
            @resume-task="onResumeTask"
            @cancel-task="onCancelTask"
            @delete-task="onDeleteTask"
            @open-dir="onOpenDir"
            @open-file="onOpenFile"
            @pause-all="runAllQueueAction('pause')"
            @resume-all="runAllQueueAction('resume')"
            @batch-pause="onBatchPauseTasks"
            @batch-resume="onBatchResumeTasks"
            @batch-delete="onBatchDeleteTasks"
            @move-tasks="onMoveQueueTasks"
            @prioritize-tasks="onPrioritizeQueueTasks"
            @clear-completed="onClearCompleted"
          />
        </div>

        <!-- View 3: History -->
        <div v-show="activeTab === 'history'" class="tab-view">
          <HistoryList
            :tasks="tasks"
            :active="activeTab === 'history'"
            :batch-busy="queueBatchBusy"
            :view-mode="listViewMode"
            @update:view-mode="setListViewMode"
            @open-file="onOpenFile"
            @open-dir="onOpenDir"
            @delete-task="onDeleteTask"
            @clear-completed="onClearCompleted"
            @batch-delete="onBatchDeleteHistory"
            @records-removed="tasks = tasks.filter(t => !$event.includes(t.id))"
          />
        </div>

        <!-- View 4: Settings (In-Page View, Not Modal!) -->
        <div v-show="activeTab === 'settings'" class="tab-view">
          <SettingsView
            :initial-settings="settings"
            :license-status="licenseStatus"
            :update-state="updateState"
            @settings-saved="handleSettingsSaved"
            @theme-changed="handleThemeChanged"
            @show-toast="showToast"
            @license-deactivated="handleLicenseDeactivated"
          />
        </div>

        <!-- View 5: Favorites, watch history and site search -->
        <div v-if="accountOpened" v-show="activeTab === 'account'" class="tab-view">
          <AccountView
            :user-info="userInfo"
            :active="activeTab === 'account'"
            :view-mode="listViewMode"
            @update:view-mode="setListViewMode"
            :queue-detail="queueLibraryVideo"
            :tasks="tasks"
            @open-tasks="handleTabChange"
            @open-selector="openLibrarySelector"
            @cancel-tasks="cancelLibraryTasks"
            @queued="showDownloadResults($event, false)"
            @open-login="showLoginModal = true"
            @session-expired="refreshUserInfo"
            @show-toast="showToast"
          />
        </div>
      </main>
    </div>

    <!-- Modals -->
    <CollectionSelectorModal
      :submitting="batchSubmitting"
      v-if="showEpisodeModal && activeEpisodeDetail && (activeEpisodeDetail as any).collectionId"
      :detail="activeEpisodeDetail"
      :initial-quality="activeEpisodeQuality"
      :initial-codec="activeEpisodeCodec"
      :initial-video="activeEpisodeVideo"
      :key="'collection-' + activeEpisodeLinkVersion"
      :user-info="userInfo"
      :history="completedTasks"
      @close="showEpisodeModal = false"
      @format-change="handleEpisodeFormatChange"
      @submit="handleEpisodeBatchSubmit"
    />
    <EpisodeSelectorModal
      v-else-if="showEpisodeModal && activeEpisodeDetail"
      :submitting="batchSubmitting"
      :detail="activeEpisodeDetail"
      :initial-quality="activeEpisodeQuality"
      :initial-codec="activeEpisodeCodec"
      :key="'episodes-' + activeEpisodeLinkVersion"
      :user-info="userInfo"
      :history="completedTasks"
      @close="showEpisodeModal = false"
      @format-change="handleEpisodeFormatChange"
      @submit="handleEpisodeBatchSubmit"
    />

    <LoginModal
      v-if="showLoginModal"
      :user-info="userInfo"
      @close="showLoginModal = false"
      @login-success="handleLoginSuccess"
      @logout-success="handleLogoutSuccess"
      @show-toast="showToast"
    />

    <!-- Modal 1: Missing File Clean Confirmation -->
    <div v-if="showMissingFileModal && missingFileTask" class="modal-backdrop" @click.self="showMissingFileModal = false">
      <div class="confirm-dialog">
        <div class="dialog-header">
          <div class="dialog-icon-wrap warn">
            <AlertTriangle :size="20" />
          </div>
          <div class="dialog-title-box">
            <h3 class="dialog-title">本地文件不存在</h3>
            <p class="dialog-desc">检测到该视频文件已在本地磁盘被移动或删除</p>
          </div>
          <button class="btn-close" @click="showMissingFileModal = false">
            <X :size="16" />
          </button>
        </div>

        <div class="dialog-body">
          <div class="file-info-card">
            <div class="file-name">{{ missingFileTask.title }}</div>
            <div v-if="missingFileTask.partTitle && missingFileTask.partTitle !== missingFileTask.title" class="file-sub">{{ missingFileTask.partTitle }}</div>
            <div class="file-path" :title="missingFileTask.outputPath">{{ missingFileTask.outputPath }}</div>
          </div>
          <p class="dialog-question">是否从已完成列表中清除此条无效记录？</p>
        </div>

        <div class="dialog-footer">
          <div class="confirm-actions">
            <button class="btn-secondary" @click="showMissingFileModal = false">保留记录</button>
            <button class="btn-danger" @click="confirmMissingFileClean">清除记录</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Global Toast Notifications -->
    <Toast
      :toasts="toasts"
      @close-toast="closeToast"
      @action-clipboard="handleClipboardAction"
    />
  </div>

  <div v-else-if="!licenseChecking" class="license-screen">
    <div class="license-glow license-glow-pink"></div>
    <div class="license-glow license-glow-blue"></div>
    <form class="license-card" @submit.prevent="activateLicense">
      <img src="./assets/images/logo-universal.png" class="license-logo" alt="BBDown Pro" />
      <div class="license-eyebrow">BBDOWN PRO</div>
      <h1>激活专业版</h1>
      <p class="license-copy">首次激活需要联网，成功后可在断网环境正常使用。</p>
      <label class="license-field">
        <span>激活码</span>
        <input
          v-model="licenseKey"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="例如：PRO-XXXX-XXXX-XXXX"
          autofocus
        />
      </label>
      <p v-if="licenseMessage" class="license-error">{{ licenseMessage }}</p>
      <button class="btn-primary license-submit" type="submit" :disabled="!licenseKey.trim() || isActivating || activationCooldown > 0">
        {{ isActivating ? '正在激活…' : '立即激活' }}
      </button>
      <p class="license-help">没有激活码？请联系卖家购买。</p>
    </form>
  </div>
</template>

<style scoped>
.license-screen {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--bg-app);
}

.license-glow {
  position: absolute;
  width: 360px;
  height: 360px;
  border-radius: 50%;
  filter: blur(100px);
  opacity: 0.13;
}

.license-glow-pink { left: -100px; top: -120px; background: var(--bili-pink); }
.license-glow-blue { right: -100px; bottom: -120px; background: var(--bili-blue); }

.license-card {
  position: relative;
  z-index: 1;
  width: min(410px, calc(100vw - 48px));
  padding: 32px;
  border-radius: 22px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-card);
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(20px);
  text-align: center;
}

.license-logo { width: 68px; height: 68px; object-fit: contain; margin-bottom: 10px; }
.license-eyebrow { color: var(--bili-pink); font-size: 10px; font-weight: 800; letter-spacing: 2.4px; }
.license-card h1 { margin: 9px 0 7px; font-size: 24px; color: var(--text-primary); }
.license-copy { margin: 0 0 22px; color: var(--text-secondary); font-size: 13px; line-height: 1.65; }
.license-field { display: block; text-align: left; }
.license-field span { display: block; margin-bottom: 7px; color: var(--text-secondary); font-size: 12px; font-weight: 600; }
.license-field input { width: 100%; height: 43px; padding: 0 13px; text-transform: uppercase; letter-spacing: 0.6px; }
.license-error { margin: 10px 0 0; color: var(--danger); font-size: 12px; line-height: 1.5; text-align: left; }
.license-submit { width: 100%; height: 42px; margin-top: 16px; }
.license-submit:disabled { opacity: 0.5; cursor: default; }
.license-help { margin: 15px 0 0; color: var(--text-muted); font-size: 11px; line-height: 1.6; }

.app-layout {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background-color: var(--bg-app);
  border-top: var(--window-top-divider-width) solid var(--border-top-divider);
}

.main-wrapper {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  position: relative;
  min-width: 0;
}

.page-content {
  flex: 1;
  overflow-y: auto;
  padding: 12px 28px 36px 28px;
}

.tab-view {
  width: 100%;
  animation: fadeIn 0.2s ease-out;
}
.queue-admission { display: flex; align-items: center; gap: 10px; flex: 0 0 auto; padding: 8px 20px; color: var(--text-secondary); }

/* Modal Dialogs */
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: var(--overlay-bg);
  backdrop-filter: blur(var(--overlay-blur));
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.15s ease-out;
}

.confirm-dialog {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  width: 440px;
  max-width: 90vw;
  box-shadow: 0 20px 40px rgba(0, 0, 0, 0.4);
  overflow: hidden;
  animation: scaleUp 0.15s ease-out;
}

.dialog-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 18px 20px 14px 20px;
  border-bottom: 1px solid var(--border-subtle);
}

.dialog-icon-wrap {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.dialog-icon-wrap.warn {
  background: rgba(245, 158, 11, 0.15);
  color: #f59e0b;
}

.dialog-icon-wrap.delete {
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
}

.dialog-title-box {
  flex: 1;
}

.dialog-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
}

.dialog-desc {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 2px 0 0 0;
}

.btn-close {
  background: transparent;
  border: none;
  color: var(--text-muted);
  cursor: pointer;
  padding: 4px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.btn-close:hover {
  background: var(--neutral-08);
  color: var(--text-primary);
}

.dialog-body {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.file-info-card {
  background: var(--neutral-03);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
}

.file-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  word-break: break-all;
}

.file-sub {
  font-size: 12px;
  color: var(--bili-pink);
  margin-top: 2px;
}

.file-path {
  font-size: 11px;
  color: var(--text-muted);
  font-family: monospace;
  margin-top: 6px;
  word-break: break-all;
}

.dialog-question {
  font-size: 13px;
  color: var(--text-secondary);
  margin: 0;
}

.checkbox-option {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
  margin-top: 4px;
  user-select: none;
}

.custom-chk {
  width: 16px;
  height: 16px;
  accent-color: var(--bili-pink);
  cursor: pointer;
}

.dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 20px;
  background: rgba(0, 0, 0, 0.15);
  border-top: 1px solid var(--border-subtle);
}

.btn-danger {
  background: #ef4444;
  color: #fff;
  border: none;
  border-radius: var(--radius-sm);
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.btn-danger:hover {
  background: #dc2626;
}
</style>
