import type { bilibili } from '../../wailsjs/go/models'

type Detail = Pick<bilibili.VideoDetail, 'type' | 'collectionId' | 'hasLinkedEpisode' | 'defaultPage' | 'totalParts'> & {
  episodes: Array<{ page: number, bvid: string }>
  collectionVideos?: Record<string, { parts: unknown[] }>
}

// one：条目指向的那一集；parts：该视频的全部分P；all：整个合集
export type DownloadRange = 'one' | 'parts' | 'all'
export interface DownloadAction { value: DownloadRange | 'choose', label: string, count?: number }

// 视频属于合集或有多集时可选的下载范围，每一项点了就执行；返回空表示直接下载。
// 番剧和课程可能含未解锁的内容，整季下载交给选集窗口。
export function downloadActions(detail: Detail, itemParts = 1): DownloadAction[] {
  const total = Math.max(detail.totalParts || 0, detail.episodes?.length || 0)
  if (total <= 1 && itemParts <= 1) return []
  const linked = detail.episodes?.[(detail.defaultPage || 1) - 1]
  const choose: DownloadAction = { value: 'choose', label: detail.collectionId ? '选择视频…' : '选择集数…' }
  if (detail.type === 'bangumi' || detail.type === 'cheese') return [{ value: 'one', label: '下载这一集' }, choose]
  const inCollection = !!detail.collectionId
  const parts = inCollection ? detail.collectionVideos?.[linked?.bvid || '']?.parts.length || itemParts : total
  const actions: DownloadAction[] = [{ value: 'one', label: parts > 1 ? `下载第 ${linked?.page || 1} 集` : '下载这个视频' }]
  if (parts > 1) actions.push({ value: 'parts', label: `下载全部 ${parts} 集` })
  if (inCollection && total > 1) actions.push({ value: 'all', label: '下载整个合集', count: total })
  return actions.length > 1 ? [...actions, choose] : []
}

// 批量下载时每个条目的范围：列表里写着哪一集就下哪一集，写着“共 N 集”就全部下载；
// 合集默认只下勾选的视频，除非选择了整个合集。
export function batchRange(item: { parts: number, subtitle: string, collectionId: number }, wholeCollections: boolean): DownloadRange {
  if (item.collectionId && wholeCollections) return 'all'
  return item.parts > 1 && !item.subtitle ? 'parts' : 'one'
}

// 连同所属合集一共多少个视频；同一合集只算一次。有合集的数量还不知道时返回 undefined。
export function wholeCount(items: Array<{ collectionId: number }>, sizes: Map<number, number>): number | undefined {
  let total = items.filter(item => !item.collectionId).length
  for (const id of new Set(items.map(item => item.collectionId).filter(Boolean))) {
    const size = sizes.get(id)
    if (!size) return undefined
    total += size
  }
  return total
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
export function accountQualities(isVip: boolean) {
  return preferredQualities.filter(option => option.value !== 'highest').map(option => !isVip && Number(option.value) > 80
    ? { ...option, disabled: true, badge: '需大会员' } : option)
}

// 没选过，或选过的清晰度现在用不了时，取账号能用的最高一档。
export function usableQuality(saved: string, isVip: boolean) {
  const usable = accountQualities(isVip).filter(option => !('disabled' in option))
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
  onProgress: (done: number) => void,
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
    } catch {
      outcome.failed++
      if (++streak === 3) {
        outcome.aborted = index < items.length - 1
        break
      }
    }
    onProgress(index + 1)
  }
  return outcome
}
