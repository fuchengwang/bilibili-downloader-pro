import type { bilibili, downloader } from '../../wailsjs/go/models'

type Detail = Pick<bilibili.VideoDetail, 'type' | 'collectionId' | 'hasLinkedEpisode' | 'defaultPage' | 'totalParts'> & {
  episodes: Array<{ page: number, bvid: string }>
  collectionVideos?: Record<string, { parts: unknown[] }>
}

// one：条目指向的那一集；parts：该视频的全部分P
export type DownloadRange = 'one' | 'parts'
export interface DownloadAction { value: DownloadRange | 'choose', label: string }

// 有多集时可选的下载范围，每一项点了就执行；返回空表示直接下载。
// 番剧和课程可能含未解锁的内容，整季下载交给选集窗口。
export function downloadActions(detail: Detail, itemParts = 1): DownloadAction[] {
  const total = Math.max(detail.totalParts || 0, detail.episodes?.length || 0)
  if (total <= 1 && itemParts <= 1) return []
  const linked = detail.episodes?.[(detail.defaultPage || 1) - 1]
  const choose: DownloadAction = { value: 'choose', label: '选择集数…' }
  if (detail.type === 'bangumi' || detail.type === 'cheese') return [{ value: 'one', label: '下载这一集' }, choose]
  const parts = detail.collectionId ? detail.collectionVideos?.[linked?.bvid || '']?.parts.length || itemParts : total
  return parts > 1 ? [{ value: 'one', label: `下载第 ${linked?.page || 1} 集` }, { value: 'parts', label: `下载全部 ${parts} 集` }, choose] : []
}

// 只看视频自己：去掉合集里的其他视频，分P照旧。合集名称保留，文件仍存到原来的文件夹。
export function ownVideo<T extends Detail>(detail: T): T {
  const linked = detail.collectionId && detail.hasLinkedEpisode ? detail.episodes[(detail.defaultPage || 1) - 1] : undefined
  return linked ? { ...detail, episodes: [linked], defaultPage: 1, totalParts: 1 } : detail
}

// 批量下载时每个条目的范围：列表里写着哪一集就下哪一集，写着“共 N 集”就全部下载。
export function batchRange(item: { parts: number, subtitle: string }): DownloadRange {
  return item.parts > 1 && !item.subtitle ? 'parts' : 'one'
}

export type LibraryState = 'adding' | 'downloading' | 'queued' | 'paused' | 'error' | 'partial' | 'completed'
export interface LibraryStatus { state: LibraryState, label: string, progress?: number, detail?: string, done?: boolean, pending?: string[] }
type StatusTask = Pick<downloader.DownloadTask, 'id' | 'qualityId' | 'qualityLabel' | 'bvid' | 'epid' | 'cid' | 'status' | 'progress' | 'partPage' | 'outputPath'>

const taskKey = (bvid: string, epid: number) => epid > 0 ? `ep${epid}` : bvid
export const itemTaskKey = (url: string) => url.match(/\/(?:play|video)\/(ep\d+|BV\w+)/)?.[1] || ''

export function groupTasks<T extends StatusTask>(tasks: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const task of tasks) {
    const key = taskKey(task.bvid, task.epid)
    const group = groups.get(key)
    if (group) group.push(task)
    else groups.set(key, [task])
  }
  return groups
}

// 已下载的清晰度，如 1080P；几集不一致时不写。
function finishedQuality(tasks: StatusTask[]) {
  const best = new Map<number, StatusTask>()
  for (const task of tasks) if ((task.qualityId || 0) >= (best.get(task.cid)?.qualityId || 0)) best.set(task.cid, task)
  const labels = new Set([...best.values()].map(task => (task.qualityLabel || '').replace(/ (?:超高清|超清|高清|清晰)$/, '')))
  return labels.size === 1 ? [...labels][0] || undefined : undefined
}

// 列表里的视频在下载任务中的状态，多集视频合并成一个。写明了某一集的历史只看那一集。
export function libraryStatus<T extends StatusTask>(item: { url: string, parts: number, subtitle: string }, groups: Map<string, T[]>,
  fileExists: (path: string) => boolean): LibraryStatus | undefined {
  const single = item.parts > 1 && !!item.subtitle
  const page = Number(item.url.match(/[?&]p=(\d+)/)?.[1] || 1)
  const key = itemTaskKey(item.url)
  const own = (groups.get(key) || []).filter(task => !single || !task.partPage || task.partPage === page)
  const isPending = (task: T) => task.status !== 'completed' && task.status !== 'cancelled'
  const isFinished = (task: T) => task.status === 'completed' && fileExists(task.outputPath)

  const ownFinished = own.filter(isFinished)
  const parts = new Set(ownFinished.map(task => task.cid)).size
  const total = single ? 1 : Math.max(1, item.parts)
  const done = parts >= total && !own.some(isPending)

  const pending = own.filter(isPending)
  const status = (state: LibraryState, label: string, progress?: number): LibraryStatus =>
    ({ state, label, done, ...(pending.length ? { pending: pending.map(task => task.id) } : {}), ...(progress === undefined ? {} : { progress }) })
  if (pending.some(task => task.status === 'downloading' || task.status === 'merging')) {
    const counted = [...pending.map(task => task.progress || 0), ...ownFinished.map(() => 100)]
    const progress = Math.min(99, Math.floor(counted.reduce((sum, value) => sum + value, 0) / counted.length))
    return status('downloading', `下载中 ${progress}%`, progress)
  }
  if (pending.some(task => task.status === 'queued')) return status('queued', '排队中')
  if (pending.some(task => task.status === 'error')) return status('error', '下载失败')
  if (pending.length) return status('paused', '已暂停')
  if (!parts) return undefined
  if (!done) return status('partial', `已下载 ${parts}/${total}`)
  return { ...status('completed', '已下载'), detail: finishedQuality(ownFinished) }
}

// 后端没有回应时也要给出结果，界面不能一直等下去。
export function withTimeout<T>(work: Promise<T>, seconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('长时间没有响应，请重试')), seconds * 1000)
  })]).finally(() => clearTimeout(timer))
}

export const preferredQualities = [
  { value: 'highest', label: '自动最高画质' },
  { value: '127', label: '8K 超高清' },
  { value: '120', label: '4K 超清' },
  { value: '116', label: '1080P 60帧' },
  { value: '112', label: '1080P 高码率' },
  { value: '80', label: '1080P 高清' },
  { value: '64', label: '720P 高清' },
  { value: '32', label: '480P 清晰' }
]

// 账号页的清晰度：全部列出，账号用不了的置灰。没有所选清晰度的视频由后端取较低的一档。
export function accountQualities(isVip: boolean, signedIn = true) {
  return preferredQualities.filter(option => option.value !== 'highest').map(option => {
    const id = Number(option.value)
    if (id > 80 && !(signedIn && isVip)) return { ...option, disabled: true, badge: '需大会员' }
    return id >= 64 && !signedIn ? { ...option, disabled: true, badge: '需登录' } : option
  })
}

// 没选过，或选过的清晰度现在用不了时，取账号能用的最高一档。
export function usableQuality(saved: string, isVip: boolean, signedIn = true) {
  const usable = accountQualities(isVip, signedIn).filter(option => !('disabled' in option))
  return usable.some(option => option.value === saved) ? saved : usable[0].value
}

export interface QueueOutcome<R> {
  results: R[]
  added: string[]
  failed: number
  aborted: boolean // 连续失败，提前停止
}

// One at a time, so the queue keeps the listed order and Bilibili does not see
// a burst of requests. Repeated failures mean the network or login is gone.
export async function queueInOrder<T extends { key: string }, R>(
  items: T[],
  queue: (item: T) => Promise<R[]>,
  onSettled: (item: T, error?: unknown) => void,
  stopped: () => boolean,
): Promise<QueueOutcome<R>> {
  const outcome: QueueOutcome<R> = { results: [], added: [], failed: 0, aborted: false }
  let streak = 0
  for (const [index, item] of items.entries()) {
    if (stopped()) break
    try {
      outcome.results.push(...await queue(item))
      outcome.added.push(item.key)
      streak = 0
      onSettled(item)
    } catch (error) {
      outcome.failed++
      onSettled(item, error)
      if (++streak === 3) {
        outcome.aborted = index < items.length - 1
        break
      }
    }
  }
  return outcome
}
