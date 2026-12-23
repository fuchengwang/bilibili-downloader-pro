<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { ChevronDown, LoaderCircle, Maximize, Minimize, Pause, Play, RotateCcw, Volume1, Volume2, VolumeX, X } from 'lucide-vue-next'
import { bilibili } from '../../wailsjs/go/models'
import { ClosePreview, GetPreview, GetCollectionVideoParts, ReadPreviewHead, ReadPreviewSegment, SetPreviewFullscreen } from '../../wailsjs/go/main/App'
import { itemTaskKey, withTimeout } from '../utils/library-download'
import { playableTrack, playSeparateTracks, type SourceReader, type StreamTrack } from '../utils/preview-stream'

const props = defineProps<{
  item: Pick<bilibili.LibraryItem, 'title' | 'cover' | 'url' | 'parts'>
  loadDetail: () => Promise<bilibili.VideoDetail>
}>()
const emit = defineEmits<{
  (e: 'close'): void
}>()

const QUALITY_KEY = 'bbdown-preview-quality'
const VOLUME_KEY = 'bbdown-preview-volume'
const recall = (key: string) => { try { return localStorage.getItem(key) || '' } catch { return '' } }
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* 仅本次有效 */ } }

interface Choice { id: number, label: string, mp4: string[], track?: StreamTrack }

const dialog = ref<HTMLElement | null>(null)
const video = ref<HTMLVideoElement | null>(null)
const frame = ref<HTMLCanvasElement | null>(null)
const detail = ref<bilibili.VideoDetail | null>(null)
const parts = ref<bilibili.EpisodeInfo[]>([])
const cid = ref(0)
const choices = ref<Choice[]>([])
const quality = ref(0)
const loading = ref(true)
const started = ref(false) // 已出现画面，此前显示封面
const frozen = ref(false) // 切换清晰度时停留在原来的画面
const error = ref('')
const ratio = ref(16 / 9) // 画面比例，决定窗口形状

const part = computed(() => parts.value.find(p => p.cid === cid.value))
const cover = computed(() => props.item.cover.replace(/^(?:http:)?\/\//, 'https://'))
const partName = (p: bilibili.EpisodeInfo) => p.longTitle || p.title
const partNumber = (p: bilibili.EpisodeInfo) => p.page && !p.epid ? p.page : p.index || p.page
const shortLabel = (label: string) => label.replace(/ (?:超高清|超清|高清|清晰|流畅)$/, '')
const qualityLabel = computed(() => shortLabel(choices.value.find(c => c.id === quality.value)?.label || ''))

let audio: StreamTrack | undefined
let stop: (() => void) | undefined
let session = 0
let startTimer: ReturnType<typeof setTimeout> | undefined
let resume = { time: 0, paused: false }
let failed = new Set<string>()
const reader: SourceReader = {
  head: (track, start, end) => withTimeout(ReadPreviewHead(track, start, end), 40),
  segment: (track, from, to) => withTimeout(ReadPreviewSegment(track, from, to), 60),
}

const supported = (type: string) => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(type)
const describe = (err: any) => err?.message || String(err)

function release() {
  clearTimeout(startTimer)
  stop?.()
  stop = undefined
  const player = video.value
  if (player?.hasAttribute('src')) {
    player.removeAttribute('src')
    player.load()
  }
}

async function open() {
  const current = ++session
  error.value = ''
  loading.value = true
  try {
    const info = await props.loadDetail()
    const bvid = itemTaskKey(props.item.url)
    let list = info.episodes || []
    if (info.type !== 'bangumi' && info.type !== 'cheese' && info.collectionId) {
      // 合集里只预览点开的这个视频
      const own = list.find(ep => ep.bvid === bvid)
      const group = info.collectionVideos?.[bvid] || (own && props.item.parts > 1 ? await withTimeout(GetCollectionVideoParts(own), 20) : undefined)
      if (group || own) list = group?.parts || [own!]
    }
    if (current !== session) return
    if (!list.length) throw new Error('没有找到可以播放的内容')
    detail.value = info
    parts.value = list
    const page = Number(props.item.url.match(/[?&]p=(\d+)/)?.[1] || 0)
    const linked = info.episodes[(info.defaultPage || 1) - 1]
    const first = (page && list.find(p => p.page === page)) || (linked && list.find(p => p.cid === linked.cid)) || list[0]
    await openPart(first.cid)
  } catch (err) {
    if (current === session) showError(describe(err))
  }
}

function showError(message: string) {
  release()
  loading.value = false
  frozen.value = false
  playing.value = false
  error.value = message
}

async function openPart(next: number, at = 0) {
  const current = ++session
  const target = parts.value.find(p => p.cid === next)
  if (!target || !detail.value) return
  release()
  cid.value = next
  error.value = ''
  loading.value = true
  started.value = frozen.value = ended.value = false
  time.value = duration.value = loaded.value = 0
  failed = new Set()
  resume = { time: at, paused: false }
  try {
    const type = detail.value.type
    const info = await withTimeout(GetPreview(target.bvid || detail.value.bvid, target.aid || detail.value.aid, target.cid, target.epid || 0, type === 'bangumi', type === 'cheese'), 25)
    if (current !== session) return
    audio = playableTrack(info.audio || [], supported)
    choices.value = (info.qualities || []).map(q => ({ id: q.id, label: q.label, mp4: [...(q.mp4 || [])], track: playableTrack(q.video || [], supported) }))
      .filter(c => c.mp4.length || c.track)
    if (!choices.value.length) throw new Error('这个视频暂时无法预览')
    const wanted = Number(recall(QUALITY_KEY)) || 64 // 720P 起播快，也足够辨认
    play(choices.value.find(c => c.id <= wanted) || choices.value[choices.value.length - 1])
  } catch (err) {
    if (current === session) showError(describe(err))
  }
}

function play(choice: Choice) {
  const player = video.value
  if (!player) return
  release()
  quality.value = choice.id
  loading.value = true
  clearTimeout(startTimer)
  if (choice.mp4.length) {
    // 这个地址迟迟没有画面时换下一个
    startTimer = setTimeout(() => { if (player.readyState === 0) recover() }, 6000)
    player.src = choice.mp4[0]
    if (resume.time) player.currentTime = resume.time
  } else {
    stop = playSeparateTracks(player, [choice.track!, ...(audio ? [audio] : [])].map(t => ({ ...t, urls: [...(t.urls || [])] })), resume.time, reader, () => recover())
  }
  if (!resume.paused) player.play().catch(() => { /* 换源会中断上一次播放；播放按钮仍可用 */ })
}

// 一路读不到时换备用地址，再换成其他清晰度，都不行才提示。
function recover() {
  const choice = choices.value.find(c => c.id === quality.value)
  if (!choice || error.value) return
  if (started.value) keepPosition()
  if (choice.mp4.length > 1) choice.mp4.shift()
  else if (choice.mp4.length && choice.track) choice.mp4 = []
  else failed.add(String(choice.id))
  const next = failed.has(String(choice.id))
    ? choices.value.find(c => !failed.has(String(c.id)) && c.mp4.length) || choices.value.find(c => !failed.has(String(c.id)))
    : choice
  if (next) play(next)
  else showError('播放失败，请检查网络后重试')
}

function keepPosition() {
  const player = video.value
  if (player && player.readyState > 0 && player.currentTime > 0) resume = { time: player.currentTime, paused: player.paused }
}

function choosePart(next: number) {
  menu.value = ''
  if (next !== cid.value) void openPart(next)
}

function changeQuality(value: number) {
  menu.value = ''
  const choice = choices.value.find(c => c.id === value)
  const player = video.value
  if (!choice || !player || choice.id === quality.value) return
  remember(QUALITY_KEY, String(choice.id))
  if (started.value && !loading.value) {
    keepPosition()
    const canvas = frame.value
    if (canvas && player.videoWidth) {
      canvas.width = player.videoWidth
      canvas.height = player.videoHeight
      canvas.getContext('2d')?.drawImage(player, 0, 0)
      frozen.value = true
    }
  }
  play(choice)
}

// WebKit 在读到元数据时还没有画面尺寸，要等 resize 或首帧。
function fitWindow() {
  const player = video.value
  if (player?.videoWidth) ratio.value = Math.min(2.4, Math.max(0.5, player.videoWidth / player.videoHeight))
}
function handleReady() {
  fitWindow()
  loading.value = false
  started.value = true
  frozen.value = false
}
function handleVideoError() {
  if (video.value?.hasAttribute('src')) recover()
}
function retry() {
  if (detail.value && cid.value) void openPart(cid.value, resume.time)
  else void open()
}

// 控制层：鼠标移动时出现，播放中静止片刻后隐去。
const playing = ref(false)
const ended = ref(false)
const time = ref(0)
const duration = ref(0)
const loaded = ref(0)
const volume = ref(1)
const muted = ref(false)
const idle = ref(false)
const fullscreen = ref(false)
const menu = ref<'' | 'parts' | 'quality'>('')
const dragging = ref<number | null>(null) // 拖动中的时间
const hover = ref<number | null>(null)
const bar = ref<HTMLElement | null>(null)
const partList = ref<HTMLElement | null>(null)
const canFullscreen = !!(document.fullscreenEnabled || (document as any).webkitFullscreenEnabled)
const shownTime = computed(() => dragging.value ?? time.value)
const percent = (seconds: number) => `${duration.value ? Math.min(100, seconds / duration.value * 100) : 0}%`

function clock(seconds: number) {
  const total = Math.max(0, Math.floor(seconds || 0))
  const parts = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
  const [h, m, s] = parts.map(value => String(value).padStart(2, '0'))
  return parts[0] ? `${parts[0]}:${m}:${s}` : `${Number(m)}:${s}`
}

let idleTimer: ReturnType<typeof setTimeout> | undefined
function wake() {
  idle.value = false
  clearTimeout(idleTimer)
  idleTimer = setTimeout(() => { if (playing.value && !menu.value && dragging.value === null) idle.value = true }, 2200)
}

function syncTime() {
  const player = video.value
  if (!player || !player.hasAttribute('src') || frozen.value) return
  time.value = player.currentTime
  if (Number.isFinite(player.duration)) duration.value = player.duration
  for (let i = 0; i < player.buffered.length; i++) {
    if (player.buffered.start(i) <= player.currentTime + 0.5 && player.buffered.end(i) >= player.currentTime) loaded.value = player.buffered.end(i)
  }
}
function syncState() {
  const player = video.value
  if (!player || frozen.value) return
  playing.value = !player.paused && !player.ended
  ended.value = player.ended
  wake()
}
function syncVolume() {
  const player = video.value
  if (!player) return
  volume.value = player.volume
  muted.value = player.muted || player.volume === 0
  remember(VOLUME_KEY, JSON.stringify([player.volume, player.muted]))
}

function togglePlay() {
  const player = video.value
  if (menu.value) { menu.value = ''; return }
  if (!player || !started.value || error.value) return
  player.paused ? void player.play().catch(() => {}) : player.pause()
}
function seek(to: number) {
  const player = video.value
  if (!player || !started.value || !duration.value) return
  player.currentTime = time.value = Math.min(Math.max(0, to), duration.value - 0.1)
}
function setVolume(value: number) {
  const player = video.value
  if (!player) return
  player.volume = Math.min(1, Math.max(0, value))
  player.muted = false
}
function toggleMute() {
  const player = video.value
  if (!player) return
  if (muted.value && !player.volume) setVolume(0.5)
  else player.muted = !player.muted
}

const timeAt = (event: PointerEvent) => {
  const rect = bar.value!.getBoundingClientRect()
  return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * duration.value
}
function startDrag(event: PointerEvent) {
  if (event.button !== 0 || !started.value || !duration.value) return
  bar.value!.setPointerCapture(event.pointerId)
  dragging.value = timeAt(event)
}
function moveOnBar(event: PointerEvent) {
  if (!duration.value) return
  hover.value = timeAt(event)
  if (dragging.value !== null) dragging.value = hover.value
}
function endDrag() {
  if (dragging.value === null) return
  seek(dragging.value)
  dragging.value = null
  wake()
}

async function toggleMenu(name: 'parts' | 'quality') {
  menu.value = menu.value === name ? '' : name
  await nextTick()
  // 只滚动列表自身，不能带动整个窗口
  const list = partList.value
  const current = list?.querySelector<HTMLElement>('.current')
  if (list && current) list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2
}

const fullscreenElement = () => document.fullscreenElement || (document as any).webkitFullscreenElement
function toggleFullscreen() {
  const box = dialog.value as any
  if (!canFullscreen || !box) return
  if (fullscreenElement()) void (document.exitFullscreen || (document as any).webkitExitFullscreen).call(document)
  else void (box.requestFullscreen || box.webkitRequestFullscreen).call(box)
}
let windowSync = Promise.resolve()
function syncFullscreen() {
  const on = !!fullscreenElement()
  if (on === fullscreen.value) return
  fullscreen.value = on
  windowSync = windowSync.then(() => SetPreviewFullscreen(on)).catch(() => {})
}

function handleKeydown(event: KeyboardEvent) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
  const player = video.value
  const onControl = (event.target as HTMLElement | null)?.closest('button, input')
  if (event.key === 'Escape') {
    if (menu.value) menu.value = ''
    else if (fullscreenElement()) toggleFullscreen()
    else return
  } else if (!player || error.value) return
  else if (event.key === ' ' && !onControl) togglePlay()
  else if (menu.value) return
  else if (event.key === 'ArrowLeft') seek(player.currentTime - 5)
  else if (event.key === 'ArrowRight') seek(player.currentTime + 5)
  else if (event.key === 'ArrowUp') setVolume(player.volume + 0.1)
  else if (event.key === 'ArrowDown') setVolume(player.volume - 0.1)
  else if (event.key.toLowerCase() === 'f' && !event.repeat) toggleFullscreen()
  else if (event.key.toLowerCase() === 'm') toggleMute()
  else return
  wake()
  event.preventDefault()
  event.stopPropagation()
}

const opener = document.activeElement as HTMLElement | null
const byKeyboard = !!opener?.matches(':focus-visible') // 用键盘打开的，关闭后回到原处
onMounted(async () => {
  window.addEventListener('keydown', handleKeydown, true)
  for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(name, syncFullscreen)
  const player = video.value!
  try {
    const [level, silent] = JSON.parse(recall(VOLUME_KEY))
    player.volume = level
    player.muted = silent
  } catch { /* 使用默认音量 */ }
  syncVolume()
  void open()
  await nextTick()
  dialog.value?.focus({ preventScroll: true })
})
onUnmounted(() => {
  session++
  clearTimeout(idleTimer)
  window.removeEventListener('keydown', handleKeydown, true)
  for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.removeEventListener(name, syncFullscreen)
  if (fullscreenElement()) toggleFullscreen()
  if (fullscreen.value) void windowSync.then(() => SetPreviewFullscreen(false))
  release()
  void ClosePreview()
  if (byKeyboard) opener?.focus({ preventScroll: true })
})
</script>

<template>
  <Teleport to="body">
    <div class="modal-overlay" @click.self="emit('close')">
      <div ref="dialog" class="preview" :class="{ idle: idle && playing && !menu, fullscreen, portrait: ratio < 1 }" :style="{ '--ratio': ratio }" role="dialog" aria-modal="true" :aria-label="item.title" tabindex="-1">
        <header @mousedown.prevent @click.self="menu = ''">
          <h2 :title="item.title">{{ item.title }}</h2>
          <div v-if="part && parts.length > 1" class="parts">
            <button class="part-toggle" :class="{ active: menu === 'parts' }" title="选集" aria-haspopup="menu" :aria-expanded="menu === 'parts'" @click="toggleMenu('parts')"><span>{{ partNumber(part) }}. {{ partName(part) }}</span><ChevronDown :size="12" /></button>
            <div v-if="menu === 'parts'" ref="partList" class="part-list" role="menu">
              <button v-for="p in parts" :key="p.cid" role="menuitemradio" :aria-checked="p.cid === cid" :class="{ current: p.cid === cid }" @click="choosePart(p.cid)"><b>{{ partNumber(p) }}</b><span>{{ partName(p) }}</span><small>{{ p.durationStr }}</small></button>
            </div>
          </div>
          <button class="close" title="关闭" aria-label="关闭" @click="emit('close')"><X :size="14" /></button>
        </header>

        <div class="screen" @pointermove="wake" @pointerdown="wake" @pointerleave="playing && !menu && dragging === null && (idle = true)">
          <video ref="video" playsinline preload="auto" :class="{ hidden: !started }"
            @click="togglePlay" @dblclick="toggleFullscreen" @loadedmetadata="fitWindow" @resize="fitWindow" @loadeddata="handleReady" @playing="handleReady(); syncState()" @pause="syncState" @ended="syncState"
            @timeupdate="syncTime" @durationchange="syncTime" @progress="syncTime" @seeked="loading = false; syncState()" @waiting="loading = true" @canplay="loading = false" @error="handleVideoError" @volumechange="syncVolume"></video>
          <img v-if="!started && cover" class="poster" :src="cover" referrerpolicy="no-referrer" alt="" />
          <canvas v-show="frozen" ref="frame"></canvas>

          <div v-if="error" class="message" role="alert">
            <div class="message-card">
              <p :title="error">{{ error.split('。')[0] }}</p>
              <button class="btn-secondary" @click="retry">重试</button>
            </div>
          </div>
          <LoaderCircle v-else-if="loading" class="spinner center" :size="32" :stroke-width="1.8" aria-label="正在加载" />

          <!-- 控件上按下鼠标不抢焦点，空格始终控制播放 -->
          <div v-show="started && !error" class="controls" @mousedown.prevent>
            <button class="tool" :title="playing ? '暂停' : ended ? '重新播放' : '播放'" :aria-label="playing ? '暂停' : ended ? '重新播放' : '播放'" @click="togglePlay"><Pause v-if="playing" :size="17" fill="currentColor" :stroke-width="1" /><RotateCcw v-else-if="ended" :size="16" /><Play v-else :size="17" fill="currentColor" /></button>
            <span class="clock">{{ clock(shownTime) }}</span>
            <div ref="bar" class="bar" :class="{ dragging: dragging !== null }" role="slider" aria-label="播放进度" :aria-valuemin="0" :aria-valuemax="Math.floor(duration)" :aria-valuenow="Math.floor(shownTime)" :aria-valuetext="clock(shownTime)"
              @pointerdown="startDrag" @pointerenter="moveOnBar" @pointermove="moveOnBar" @pointerup="endDrag" @pointercancel="dragging = null" @pointerleave="hover = null">
              <div class="rail"><i class="loaded" :style="{ width: percent(loaded) }"></i><i class="played" :style="{ width: percent(shownTime) }"></i></div>
              <span class="knob" :style="{ left: percent(shownTime) }"></span>
              <span v-if="hover !== null || dragging !== null" class="bubble" :style="{ left: percent(dragging ?? hover ?? 0) }">{{ clock(dragging ?? hover ?? 0) }}</span>
            </div>
            <span class="clock">{{ clock(duration) }}</span>
            <div class="volume">
              <button class="tool" :title="muted ? '取消静音' : '静音'" :aria-label="muted ? '取消静音' : '静音'" @click="toggleMute"><VolumeX v-if="muted" :size="17" /><Volume1 v-else-if="volume < 0.5" :size="17" /><Volume2 v-else :size="17" /></button>
              <input type="range" min="0" max="1" step="0.02" aria-label="音量" tabindex="-1" :value="muted ? 0 : volume" :style="{ '--level': `${(muted ? 0 : volume) * 100}%` }" @mousedown.stop @input="setVolume(Number(($event.target as HTMLInputElement).value))" @change="dialog?.focus({ preventScroll: true })" />
            </div>
            <div v-if="choices.length" class="quality">
              <button class="tool text" :class="{ active: menu === 'quality' }" title="清晰度" aria-haspopup="menu" :aria-expanded="menu === 'quality'" @click="toggleMenu('quality')">{{ qualityLabel }}</button>
              <div v-if="menu === 'quality'" class="quality-list" role="menu">
                <button v-for="c in choices" :key="c.id" role="menuitemradio" :aria-checked="c.id === quality" :class="{ current: c.id === quality }" @click="changeQuality(c.id)">{{ shortLabel(c.label) }}</button>
              </div>
            </div>
            <button v-if="canFullscreen" class="tool" :title="fullscreen ? '退出全屏' : '全屏'" :aria-label="fullscreen ? '退出全屏' : '全屏'" @click="toggleFullscreen"><Minimize v-if="fullscreen" :size="16" /><Maximize v-else :size="16" /></button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 窗口按视频原比例贴合画面，竖屏就是竖窗；标题在画面之外，操作收成一条，静止后隐去。 */
.preview {
  --title: 30px;
  position: relative;
  width: max(336px, min(960px, 88vw, calc((86vh - var(--title)) * var(--ratio))));
  border-radius: 12px;
  outline: none;
  background: var(--bg-modal);
  box-shadow: var(--shadow-lg);
  user-select: none;
  -webkit-user-select: none;
  animation: scaleIn 0.25s cubic-bezier(0.16, 1, 0.3, 1);
  transition: width 0.28s cubic-bezier(0.16, 1, 0.3, 1);
}

header { position: relative; z-index: 2; display: flex; align-items: center; gap: 3px; height: var(--title); padding: 0 4px 0 12px; }
h2 { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary); font-size: 12px; font-weight: 600; line-height: 20px; }
.parts { position: relative; display: flex; flex: 0 1 auto; min-width: 96px; }
.portrait .parts { position: static; }
.part-toggle { max-width: 100%; height: 22px; padding: 0 5px 0 6px; gap: 2px; border-radius: 5px; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 400; }
.part-toggle span { min-width: 0; line-height: 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.part-toggle svg { flex-shrink: 0; opacity: 0.7; }
.close { flex-shrink: 0; width: 26px; height: 22px; margin-left: auto; padding: 0; border-radius: 5px; background: transparent; color: var(--text-secondary); }
.part-toggle:hover, .part-toggle.active, .close:hover { background: var(--neutral-06); color: var(--text-primary); }

.part-list { position: absolute; top: 27px; left: 0; width: 340px; max-height: min(330px, 48vh); display: flex; flex-direction: column; gap: 1px; padding: 5px; overflow-y: auto; border: 1px solid var(--border-popover); border-radius: 11px; background: var(--bg-modal); box-shadow: var(--shadow-lg); }
.portrait .part-list { top: var(--title); left: 8px; width: calc(100% - 16px); }
.part-list button { flex-shrink: 0; justify-content: flex-start; gap: 0; height: 33px; padding: 0 10px; border-radius: 7px; background: transparent; color: var(--text-primary); font-size: 12.5px; font-weight: 400; text-align: left; }
.part-list button:hover { background: var(--neutral-06); }
.part-list b { flex: 0 0 26px; color: var(--text-muted); font-weight: 400; font-variant-numeric: tabular-nums; }
.part-list span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.part-list small { margin-left: 12px; color: var(--text-muted); font-size: 11.5px; font-weight: 400; font-variant-numeric: tabular-nums; }
.part-list .current, .part-list .current b { color: var(--bili-pink); font-weight: 600; }

.screen { position: relative; aspect-ratio: var(--ratio); overflow: hidden; border-radius: 0 0 12px 12px; background: #000; color: #fff; }
.idle .screen { cursor: none; }
video, canvas, .poster { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
video.hidden { opacity: 0; }
.poster { object-fit: cover; filter: brightness(0.6); } /* 压暗封面，突出上面的提示 */
canvas { pointer-events: none; }

.controls {
  position: absolute;
  left: 50%;
  bottom: 14px;
  width: min(640px, calc(100% - 28px));
  height: 42px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border-radius: 12px;
  background: rgba(28, 28, 32, 0.72);
  backdrop-filter: blur(20px) saturate(1.5);
  -webkit-backdrop-filter: blur(20px) saturate(1.5);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1), 0 4px 16px rgba(0, 0, 0, 0.24);
  transform: translateX(-50%);
  transition: opacity 0.2s;
}
.idle .controls { opacity: 0; pointer-events: none; }
.portrait .controls { flex-wrap: wrap; align-content: center; height: 70px; }
.portrait .bar { order: -1; flex: 1 0 calc(100% - 16px); }
.portrait .clock + .bar + .clock { margin-right: auto; }
.portrait .clock + .bar + .clock::before { content: '/'; margin: 0 5px 0 1px; opacity: 0.5; }

.tool { flex-shrink: 0; width: 32px; height: 30px; padding: 0; border-radius: 7px; background: transparent; color: rgba(255, 255, 255, 0.92); }
.tool:hover, .tool.active { background: rgba(255, 255, 255, 0.15); color: #fff; }
.tool.text { width: auto; padding: 0 8px; font-size: 12px; }
button:focus-visible { outline: 2px solid var(--bili-pink); outline-offset: 1px; }
.clock { flex-shrink: 0; font-size: 11.5px; font-variant-numeric: tabular-nums; color: rgba(255, 255, 255, 0.86); }

.bar { position: relative; flex: 1; min-width: 0; height: 18px; margin: 0 8px; display: flex; align-items: center; cursor: pointer; touch-action: none; }
.rail { position: relative; width: 100%; height: 4px; overflow: hidden; border-radius: 4px; background: rgba(255, 255, 255, 0.2); }
.rail i { position: absolute; left: 0; top: 0; bottom: 0; }
.loaded { background: rgba(255, 255, 255, 0.22); }
.played { background: var(--bili-pink); }
.knob { position: absolute; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4); transform: scale(0); transition: transform 0.12s; pointer-events: none; }
.bar:hover .knob, .bar.dragging .knob { transform: scale(1); }
.bubble { position: absolute; bottom: 30px; padding: 3px 7px; border-radius: 6px; background: rgba(28, 28, 32, 0.9); font-size: 11.5px; font-variant-numeric: tabular-nums; transform: translateX(-50%); pointer-events: none; }

.volume { display: flex; align-items: center; }
.volume input { width: 0; height: 18px; border: 0; opacity: 0; appearance: none; -webkit-appearance: none; background: transparent; box-shadow: none; cursor: pointer; transition: width 0.16s, opacity 0.16s, margin 0.16s; }
.volume:hover input, .volume input:active { width: 64px; margin: 0 6px 0 4px; opacity: 1; }
.volume input::-webkit-slider-runnable-track { height: 4px; border-radius: 4px; background: linear-gradient(to right, #fff var(--level), rgba(255, 255, 255, 0.24) var(--level)); }
.volume input::-webkit-slider-thumb { -webkit-appearance: none; width: 12px; height: 12px; margin-top: -4px; border-radius: 50%; background: #fff; }

.quality { position: relative; }
.quality-list { position: absolute; right: 0; bottom: 42px; min-width: 104px; display: flex; flex-direction: column; gap: 1px; padding: 4px; border-radius: 10px; background: rgba(28, 28, 32, 0.95); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1), 0 8px 24px rgba(0, 0, 0, 0.35); }
.quality-list button { height: 30px; padding: 0 12px; border-radius: 7px; background: transparent; color: rgba(255, 255, 255, 0.86); font-size: 12px; font-weight: 400; white-space: nowrap; }
.quality-list button:hover { background: rgba(255, 255, 255, 0.12); }
.quality-list .current { color: var(--bili-pink); font-weight: 600; }

.center { position: absolute; inset: 0; margin: auto; }
.spinner.center { filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.6)); pointer-events: none; }
.message { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px; }
.message-card { display: flex; align-items: center; gap: 14px; max-width: 100%; padding: 7px 7px 7px 16px; border-radius: 12px; background: var(--bg-modal); box-shadow: var(--shadow-lg); }
.message-card p { min-width: 0; color: var(--text-primary); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.message-card button { flex-shrink: 0; height: 30px; padding: 0 14px; font-size: 12.5px; }

.preview.fullscreen { width: 100vw; height: 100vh; border-radius: 0; box-shadow: none; animation: none; transition: none; }
.fullscreen header { display: none; }
.fullscreen .screen { height: 100%; aspect-ratio: auto; border-radius: 0; }
.fullscreen .controls { bottom: 28px; }
@media (prefers-reduced-motion: reduce) { .preview { animation: none; transition: none; } }
</style>
