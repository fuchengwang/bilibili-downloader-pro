import { ref, shallowRef } from 'vue'

export interface FeedPage<T> {
  items: T[]
  next: string
  hasMore: boolean
}

// Loads one page at a time. Starting over invalidates any response in flight,
// so a slow result for an earlier search cannot appear in the current list.
export function createLibraryFeed<T extends { key: string }>(fetchPage: (cursor: string) => Promise<FeedPage<T>>) {
  const items = shallowRef<T[]>([])
  const loading = ref(false)
  const done = ref(false)
  const error = ref('')
  let cursor = ''
  let request = 0

  async function load() {
    const current = ++request
    loading.value = true
    error.value = ''
    try {
      const page = await fetchPage(cursor)
      if (current !== request) return
      // Page numbers shift when something is added or watched meanwhile.
      const seen = new Set(items.value.map(item => item.key))
      const added = (page.items || []).filter(item => !seen.has(item.key) && seen.add(item.key))
      if (added.length) items.value = [...items.value, ...added]
      cursor = page.next
      done.value = !page.hasMore
    } catch (err: any) {
      if (current === request) error.value = String(err?.message || err || '加载失败')
    } finally {
      if (current === request) loading.value = false
    }
  }

  function clear() {
    request++
    cursor = ''
    items.value = []
    loading.value = false
    done.value = false
    error.value = ''
  }

  return {
    items, loading, done, error, clear,
    reset() { clear(); return load() },
    retry: load,
    // Scrolling never retries a failure by itself; the user does.
    async loadMore() { if (!loading.value && !done.value && !error.value) await load() },
  }
}
