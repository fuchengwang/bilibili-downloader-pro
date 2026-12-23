// 高清晰度的画面和声音是两个文件。这里分别按段读取，交给同一个播放器，由浏览器保证声画同步。

export interface StreamTrack { urls: string[], mime: string, codecs: string, index: string, source?: string }
// 有些视频只能由后端读取，这里按编号索取。
export interface SourceReader {
  head: (track: string, indexStart: number, indexEnd: number) => Promise<{ init: string, index: string }>
  segment: (track: string, from: number, to: number) => Promise<string>
}
export interface Segment { start: number, end: number, from: number, to: number }

const AHEAD = 24 // 提前读取的秒数
const BEHIND = 30 // 播放过后保留的秒数

export const trackType = (track: StreamTrack) => `${track.mime}; codecs="${track.codecs}"`

// 同一清晰度可能有多种编码，优先选各平台解码最稳的 H.264。
export function playableTrack(tracks: StreamTrack[], supported: (type: string) => boolean): StreamTrack | undefined {
  const rank = (track: StreamTrack) => ['avc', 'hvc', 'hev'].findIndex(name => track.codecs.startsWith(name)) >>> 0
  return tracks.filter(track => supported(trackType(track))).sort((a, b) => rank(a) - rank(b))[0]
}

// 读取 sidx 索引，得到每一段的时间和字节位置。position 是索引在文件中的位置。
export function parseSegments(data: ArrayBuffer, indexStart: number, position = indexStart): Segment[] {
  const view = new DataView(data)
  if (view.getUint32(indexStart + 4) !== 0x73696478) throw new Error('视频索引无法识别')
  const wide = view.getUint8(indexStart + 8) > 0
  const scale = view.getUint32(indexStart + 16)
  let at = indexStart + 20
  const number = () => {
    const value = wide ? Number(view.getBigUint64(at)) : view.getUint32(at)
    at += wide ? 8 : 4
    return value
  }
  let time = number()
  let from = position + view.getUint32(indexStart) + number()
  const count = view.getUint16(at + 2)
  at += 4
  return Array.from({ length: count }, () => {
    const size = view.getUint32(at) & 0x7fffffff
    const segment = { start: time / scale, end: (time + view.getUint32(at + 4)) / scale, from, to: from + size - 1 }
    time += view.getUint32(at + 4)
    from += size
    at += 12
    return segment
  })
}

// 从 time 起第一个还没有读取的段；ranges 是已经缓存的时间。
export function nextSegment(segments: Segment[], ranges: Array<[number, number]>, time: number): number {
  const edge = ranges.find(([start, end]) => start <= time + 0.1 && end > time)?.[1] ?? time
  const index = segments.findIndex(segment => segment.end > edge + 0.1)
  return index < 0 ? segments.length : index
}

// 缓存满时可以清掉的一段：优先是与当前位置不相连的，其次是刚播过的；没有则等播放前进。
// 浏览器会一直删到下一个关键帧，因此只清到当前分段的开头，以免删掉正在播放的画面。
export function removable(segments: Segment[], ranges: Array<[number, number]>, time: number): [number, number] | undefined {
  const apart = ranges.find(([start, end]) => end <= time || start > time + 0.5)
  if (apart) return apart
  const start = ranges[0]?.[0] ?? 0
  const current = segments.find(segment => segment.end > time)?.start ?? 0
  return current > start + 0.5 ? [start, current] : undefined
}

const bytesOf = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0)).buffer

const rangesOf = (buffered: TimeRanges) => Array.from({ length: buffered.length }, (_, i) => [buffered.start(i), buffered.end(i)] as [number, number])

// 有的节点会一直不回应。隔一小会儿就同时试下一个地址，用最先回应的那个。
export function firstResponse(urls: string[], from: number, to: number, signal: AbortSignal, wait = 1500) {
  return new Promise<{ response: Response, url: string, cancel: () => void }>((resolve, reject) => {
    const requests: AbortController[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    let settled = false
    const finish = (winner?: AbortController) => {
      settled = true
      clearTimeout(timer)
      for (const request of requests) if (request !== winner) request.abort()
    }
    const abort = () => {
      if (!settled) { finish(); reject(new Error('已停止读取')) }
      else for (const request of requests) request.abort()
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) return abort()
    const start = () => {
      clearTimeout(timer)
      const url = urls[requests.length]
      if (settled || !url) return
      const request = new AbortController()
      requests.push(request)
      timer = setTimeout(requests.length < urls.length ? start : () => { if (!settled) { finish(); reject(new Error('视频读取超时')) } }, requests.length < urls.length ? wait : 12_000)
      fetch(url, { headers: { Range: `bytes=${from}-${to}` }, signal: request.signal, referrerPolicy: 'no-referrer', credentials: 'omit' }).then(response => {
        if (settled) return
        if (response.status !== 206) throw new Error(`视频读取失败（${response.status}）`)
        finish(request)
        resolve({ response, url, cancel: () => request.abort() })
      }).catch(error => {
        if (settled) return
        if (++failures === urls.length) { finish(); reject(error) }
        else if (failures === requests.length) start()
      })
    }
    start()
  })
}

interface Lane { track: StreamTrack, buffer: SourceBuffer, segments: Segment[], next: number, busy: boolean, request?: AbortController }

export function playSeparateTracks(video: HTMLVideoElement, tracks: StreamTrack[], startAt: number, reader: SourceReader, onError: (error: Error) => void): () => void {
  const source = new MediaSource()
  const address = URL.createObjectURL(source)
  const lanes: Lane[] = []
  let closed = false
  const opening = new AbortController()

  const fail = (error: unknown) => {
    if (closed) return
    stop()
    onError(error instanceof Error ? error : new Error(String(error)))
  }

  async function read(track: StreamTrack, from: number, to: number, signal: AbortSignal) {
    let last: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { response, url, cancel } = await firstResponse(track.urls, from, to, signal)
        const timer = setTimeout(cancel, 20_000)
        try {
          const data = await response.arrayBuffer()
          track.urls.sort((a, b) => Number(b === url) - Number(a === url)) // 下一段先用刚才顺利的地址
          return data
        } catch (error) {
          track.urls.sort((a, b) => Number(a === url) - Number(b === url))
          throw error
        } finally {
          clearTimeout(timer)
        }
      } catch (error) {
        if (signal.aborted) throw error
        last = error
      }
    }
    throw last
  }

  async function readSegment(track: StreamTrack, segment: Segment, signal: AbortSignal) {
    if (!track.source) return read(track, segment.from, segment.to, signal)
    const data = await reader.segment(track.source, segment.from, segment.to)
    if (signal.aborted) throw new Error('已跳到别处')
    return bytesOf(data)
  }

  async function readHead(track: StreamTrack) {
    const [from, to] = track.index.split('-').map(Number)
    if (track.source) {
      const head = await reader.head(track.source, from, to)
      return { track, init: bytesOf(head.init), segments: parseSegments(bytesOf(head.index), 0, from) }
    }
    const data = await read(track, 0, to, opening.signal)
    return { track, init: data.slice(0, from), segments: parseSegments(data, from) }
  }

  const settle = (buffer: SourceBuffer, run: () => void) => new Promise<void>((resolve, reject) => {
    const finish = (event: Event) => {
      buffer.removeEventListener('updateend', finish)
      buffer.removeEventListener('error', finish)
      event.type === 'error' ? reject(new Error('视频解码失败')) : resolve()
    }
    buffer.addEventListener('updateend', finish)
    buffer.addEventListener('error', finish)
    try { run() } catch (error) {
      buffer.removeEventListener('updateend', finish)
      buffer.removeEventListener('error', finish)
      reject(error)
    }
  })

  async function pump(lane: Lane) {
    if (lane.busy || closed) return
    lane.busy = true
    try {
      while (!closed && lane.next < lane.segments.length && lane.segments[lane.next].start < video.currentTime + AHEAD) {
        const index = lane.next
        const segment = lane.segments[index]
        lane.request = new AbortController()
        let data: ArrayBuffer
        try {
          data = await readSegment(lane.track, segment, lane.request.signal)
        } catch (error) {
          if (lane.request.signal.aborted) continue // 已跳到别处，从新位置继续
          throw error
        }
        if (closed || source.readyState === 'closed') return
        if (lane.next !== index) continue
        const old = video.currentTime - BEHIND
        const first = lane.buffer.buffered.length ? lane.buffer.buffered.start(0) : Infinity
        if (old > first + 10) await settle(lane.buffer, () => lane.buffer.remove(0, old))
        // 4K 等画面很大时缓存会满：腾出位置后放入同一份数据，不重新读取。
        while (!closed && lane.next === index) {
          try {
            await settle(lane.buffer, () => lane.buffer.appendBuffer(data))
            break
          } catch (error) {
            if ((error as Error).name !== 'QuotaExceededError' || !lane.buffer.buffered.length) throw error
            const spare = removable(lane.segments, rangesOf(lane.buffer.buffered), video.currentTime)
            if (spare) await settle(lane.buffer, () => lane.buffer.remove(...spare))
            else await new Promise(resolve => setTimeout(resolve, 500))
          }
        }
        if (closed) return
        if (lane.next === index) lane.next++
        skipGap()
      }
      if (!closed && source.readyState === 'open' && lanes.every(l => l.next >= l.segments.length && !l.buffer.updating)) source.endOfStream()
    } catch (error) {
      fail(error)
    } finally {
      lane.busy = false
    }
  }
  const pumpAll = () => { for (const lane of lanes) void pump(lane) }

  // 有的视频第一帧略晚于 0 秒，跳过这一点空白，避免停在开头。
  function skipGap() {
    const ranges = rangesOf(video.buffered)
    const time = video.currentTime
    if (video.seeking && ranges.some(([start, end]) => start <= time && end > time)) return
    const next = ranges.find(([start]) => start > time && start - time < 0.5)
    if (next && !ranges.some(([start, end]) => start <= time && end > time)) video.currentTime = next[0] + 0.01
  }

  function handleSeek() {
    for (const lane of lanes) {
      const next = nextSegment(lane.segments, rangesOf(lane.buffer.buffered), video.currentTime)
      if (next === lane.next) continue
      lane.next = next
      lane.request?.abort()
    }
    pumpAll()
  }

  source.addEventListener('sourceopen', async () => {
    URL.revokeObjectURL(address)
    try {
      const heads = await Promise.all(tracks.map(readHead))
      if (closed) return
      for (const { track, segments } of heads) {
        lanes.push({ track, segments, buffer: source.addSourceBuffer(trackType(track)), next: nextSegment(segments, [], startAt), busy: false })
      }
      source.duration = Math.max(...heads.map(head => head.segments[head.segments.length - 1]?.end || 0))
      await Promise.all(heads.map((head, i) => settle(lanes[i].buffer, () => lanes[i].buffer.appendBuffer(head.init))))
      if (closed) return
      if (startAt > 0) video.currentTime = Math.min(startAt, source.duration - 0.5)
      video.addEventListener('seeking', handleSeek)
      video.addEventListener('timeupdate', pumpAll)
      pumpAll()
    } catch (error) {
      fail(error)
    }
  }, { once: true })
  video.src = address

  function stop() {
    if (closed) return
    closed = true
    opening.abort()
    for (const lane of lanes) lane.request?.abort()
    video.removeEventListener('seeking', handleSeek)
    video.removeEventListener('timeupdate', pumpAll)
    URL.revokeObjectURL(address)
  }
  return stop
}
