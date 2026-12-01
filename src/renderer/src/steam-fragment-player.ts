import { steamFragmentUrl, type SteamFragmentStream } from '@shared/steam-clip'

export function streamStart(stream: SteamFragmentStream): number {
  // 保留起点之前的关键帧供浏览器解码，进度条从用户所选的起点算起。
  return Math.min(stream.start, stream.segmentSeconds * 2)
}

function updateBuffer(buffer: SourceBuffer, action: () => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const listeners = new AbortController()
    const finish = (error?: unknown) => {
      listeners.abort()
      if (error) reject(error)
      else resolve()
    }
    const options = { once: true, signal: listeners.signal }
    signal.addEventListener('abort', () => finish(signal.reason), options)
    buffer.addEventListener('updateend', () => finish(), options)
    buffer.addEventListener('error', () => finish(new Error('分片无法解码')), options)
    try {
      action()
    } catch (error) {
      finish(error)
    }
  })
}

export function streamSteamVideo(
  video: HTMLVideoElement,
  id: string,
  revision: string,
  stream: SteamFragmentStream,
  onFailure: () => void,
  initialTime = 0
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  if (typeof MediaSource === 'undefined' || !stream.mimeTypes.every(type => MediaSource.isTypeSupported(type))) {
    queueMicrotask(() => { if (!signal.aborted) onFailure() })
    return () => controller.abort()
  }

  const source = new MediaSource()
  const url = URL.createObjectURL(source)
  const buffers: SourceBuffer[] = []
  const start = streamStart(stream)
  const end = start + stream.duration
  const origin = stream.start - start
  const initial = start + Math.max(0, Math.min(initialTime, stream.duration - 0.04))
  const ahead = Math.min(9, stream.segmentSeconds * 2)
  let next = 0
  let target: number | null = initial
  let loadingSeek: number | null = null
  let ready = false
  let started = false
  let filling = false
  let firstFrameTimer: ReturnType<typeof setTimeout> | undefined
  let loadingFragment: { index: number; controller: AbortController } | undefined

  function fail(): void {
    if (signal.aborted) return
    controller.abort()
    onFailure()
  }

  function segmentAt(time: number): number {
    return Math.floor((time + origin - stream.firstSegmentStart) / stream.segmentSeconds)
  }

  function bufferedAt(time: number): { start: number; end: number } | undefined {
    for (let index = 0; index < video.buffered.length; index++) {
      const before = video.buffered.start(index)
      const after = video.buffered.end(index)
      if (before <= time + 0.05 && after > time) return { start: before, end: after }
    }
  }

  async function append(fragment: number): Promise<void> {
    const request = new AbortController()
    loadingFragment = { index: fragment, controller: request }
    const fetchSignal = AbortSignal.any([request.signal, signal])
    try {
      await Promise.all(buffers.map(async (buffer, track) => {
        const response = await fetch(steamFragmentUrl(id, revision, track, fragment), { signal: fetchSignal })
        if (!response.ok) throw new Error('录像分片暂不可读')
        const data = await response.arrayBuffer()
        await updateBuffer(buffer, () => {
          if (stream.compatible) buffer.timestampOffset = (fragment - 1) * stream.segmentSeconds
          buffer.appendBuffer(data)
        }, signal)
      }))
    } catch (error) {
      if (!request.signal.aborted || signal.aborted) throw error
    } finally {
      loadingFragment = undefined
    }
  }

  function evictBefore(time: number): Promise<void[]> {
    return Promise.all(buffers.map(buffer => {
      if (time <= 0 || !buffer.buffered.length || buffer.buffered.start(0) >= time) return Promise.resolve()
      return updateBuffer(buffer, () => buffer.remove(0, time), signal)
    }))
  }

  async function fill(): Promise<void> {
    if (!ready || filling || signal.aborted) return
    filling = true
    try {
      while (!signal.aborted) {
        const position = video.currentTime
        if (started && video.seeking && position !== loadingSeek && !bufferedAt(position)) target = position
        if (target !== null) {
          const seek = target
          target = null
          if (!bufferedAt(seek)) {
            loadingSeek = seek
            const lead = stream.compatible ? 0 : 1
            next = Math.max(0, Math.min(stream.segmentCount - 1, segmentAt(seek) - lead))
            await evictBefore(end)
            if (target !== null) continue
          }
        }
        const time = started ? video.currentTime : initial
        if (video.ended) return
        const buffered = bufferedAt(time)
        if (buffered) loadingSeek = null
        if (!started && buffered) {
          started = true
          video.currentTime = Math.max(initial, buffered.start)
          void video.play().catch(() => { if (video.error) fail() })
        }
        if (next >= stream.segmentCount || (buffered && buffered.end >= end - 0.06)) {
          if (!started || !buffered) throw new Error('所选位置缺少可播放的分片')
          if (source.readyState === 'open') source.endOfStream()
          return
        }
        if (buffered && buffered.end >= time + ahead) return
        if (next >= Math.max(1, segmentAt(time + ahead) + 2)) {
          if (!buffered || buffered.end <= time + 0.05) throw new Error('所选位置缺少可播放的分片')
          return
        }
        await evictBefore(time - stream.segmentSeconds)
        await append(++next)
      }
    } catch {
      fail()
    } finally {
      filling = false
    }
  }

  async function open(): Promise<void> {
    try {
      for (const type of stream.mimeTypes) {
        const buffer = source.addSourceBuffer(type)
        buffer.timestampOffset = -origin
        buffer.appendWindowEnd = end
        buffers.push(buffer)
      }
      source.duration = end
      if (!stream.compatible) await append(0)
      ready = true
      await fill()
    } catch {
      fail()
    }
  }

  source.addEventListener('sourceopen', () => void open(), { once: true, signal })
  video.addEventListener('seeking', () => {
    if (!started) return
    const time = Math.max(start, Math.min(video.currentTime, end - 0.001))
    if (video.currentTime !== time) video.currentTime = time
    if (time !== loadingSeek) {
      target = time
      if (stream.compatible && loadingFragment && !bufferedAt(time) && loadingFragment.index !== segmentAt(time) + 1) {
        loadingFragment.controller.abort()
      }
    }
    void fill()
  }, { signal })
  video.addEventListener('timeupdate', () => void fill(), { signal })
  video.addEventListener('waiting', () => void fill(), { signal })
  video.addEventListener('error', fail, { signal })
  video.addEventListener('loadeddata', () => clearTimeout(firstFrameTimer), { once: true, signal })
  firstFrameTimer = setTimeout(fail, stream.compatible ? 60000 : 12000)
  video.src = url

  return () => {
    clearTimeout(firstFrameTimer)
    controller.abort()
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
