import { steamFragmentUrl, type SteamFragmentStream } from '@shared/steam-clip'

export interface SteamPlaybackProblem {
  message: string
  retryable: boolean
}

interface SteamVideoControls {
  seek: (position: number) => void
  retry: () => void
  dispose: () => void
}

class FragmentReadError extends Error {
  constructor(readonly fragment: number) {
    super('录像分片读取失败')
  }
}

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
  onProblem: (problem: SteamPlaybackProblem | null) => void,
  initialTime = 0
): SteamVideoControls {
  const controller = new AbortController()
  const { signal } = controller
  if (typeof MediaSource === 'undefined' || !stream.mimeTypes.every(type => MediaSource.isTypeSupported(type))) {
    queueMicrotask(() => { if (!signal.aborted) onFailure() })
    return { dispose: () => controller.abort(), seek() {}, retry() {} }
  }

  const source = new MediaSource()
  const url = URL.createObjectURL(source)
  const buffers: SourceBuffer[] = []
  const start = streamStart(stream)
  const end = start + stream.duration
  const tailTolerance = Math.min(0.16, Math.max(0.04, stream.duration * 0.025))
  const initial = start + Math.max(0, Math.min(initialTime, stream.duration - tailTolerance))
  const ahead = Math.min(9, stream.segmentSeconds * 2)
  let next = 0
  let target: number | null = initial
  let loadingSeek: number | null = null
  let initLoaded = stream.compatible === true
  let ready = false
  let started = false
  let filling = false
  let cursorBeforeSeek: number | null = null
  let seekToTail = false
  let problem: SteamPlaybackProblem | null = null
  let firstFrameLoaded = false
  let firstFrameTimer: ReturnType<typeof setTimeout> | undefined
  let loadingFragment: { index: number; controller: AbortController } | undefined

  function fail(): void {
    if (signal.aborted) return
    controller.abort()
    onFailure()
  }

  function reportProblem(value: SteamPlaybackProblem | null): void {
    problem = value
    onProblem(value)
  }

  function segmentAt(time: number): number {
    return Math.floor((time + stream.start - start - stream.firstSegmentStart) / stream.segmentSeconds)
  }

  function bufferedAt(time: number): { start: number; end: number } | undefined {
    for (let index = 0; index < video.buffered.length; index++) {
      const before = video.buffered.start(index)
      const after = video.buffered.end(index)
      if (before <= time + 0.05 && after > time) return { start: before, end: after }
    }
  }

  async function append(fragment: number): Promise<boolean> {
    const request = new AbortController()
    loadingFragment = { index: fragment, controller: request }
    const fetchSignal = AbortSignal.any([request.signal, signal, AbortSignal.timeout(stream.compatible ? 60000 : 15000)])
    try {
      let data: ArrayBuffer[]
      try {
        // 两条轨道都读成功才交给播放器，失败重试不会只重复追加其中一条。
        data = await Promise.all(buffers.map(async (_, track) => {
          const response = await fetch(steamFragmentUrl(id, revision, track, fragment), { signal: fetchSignal })
          if (!response.ok) throw new Error('录像分片暂不可读')
          return response.arrayBuffer()
        }))
      } catch {
        if (request.signal.aborted) return false
        throw new FragmentReadError(fragment)
      }
      if (request.signal.aborted) return false
      signal.throwIfAborted()
      if (cursorBeforeSeek !== null) {
        if (target !== null && bufferedAt(target)) return false
        await evictBefore(end)
        cursorBeforeSeek = null
      }
      await Promise.all(buffers.map((buffer, track) => updateBuffer(buffer, () => {
        if (stream.compatible) buffer.timestampOffset = (fragment - 1) * stream.segmentSeconds
        buffer.appendBuffer(data[track])
      }, signal)))
      return true
    } finally {
      request.abort()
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
    if (!ready || filling || problem || signal.aborted) return
    filling = true
    try {
      if (!initLoaded) initLoaded = await append(0)
      while (!signal.aborted) {
        const position = video.currentTime
        if (started && video.seeking && position !== loadingSeek && !bufferedAt(position)) target = position
        if (target !== null) {
          const seek = target
          target = null
          if (!bufferedAt(seek)) {
            loadingSeek = seek
            const lead = stream.compatible ? 0 : 1
            if (started && cursorBeforeSeek === null) cursorBeforeSeek = next
            next = Math.max(0, Math.min(stream.segmentCount - 1, segmentAt(seek) - lead))
          } else if (cursorBeforeSeek !== null) {
            next = cursorBeforeSeek
            cursorBeforeSeek = null
          }
        }
        const time = started ? video.currentTime : initial
        if (video.ended && !seekToTail) return
        const buffered = bufferedAt(time)
        if (buffered) loadingSeek = null
        if (!started && buffered) {
          started = true
          if (!firstFrameLoaded && video.readyState < 2) {
            firstFrameTimer = setTimeout(() => { if (!problem && !firstFrameLoaded) fail() }, 12000)
          }
          video.currentTime = Math.max(initial, buffered.start)
          void video.play().catch(() => { if (video.error) fail() })
        }
        if (buffered && buffered.end >= end - tailTolerance) {
          if (source.readyState === 'open') source.endOfStream()
          if (seekToTail) {
            seekToTail = false
            video.currentTime = Math.max(buffered.start, start, buffered.end - 0.04)
          }
          return
        }
        if (next >= stream.segmentCount) {
          // endOfStream 已确认尾部。媒体元素的 ended 可能晚于最后一次 timeupdate。
          if (source.readyState === 'ended') return
          reportProblem({ message: '录像尾部分片不完整，当前画面可以继续播放。', retryable: false })
          return
        }
        if (buffered && buffered.end >= time + ahead) return
        if (next >= Math.max(1, segmentAt(time + ahead) + 2)) {
          if (!buffered || buffered.end <= time + 0.05) {
            reportProblem({ message: '这个位置附近的录像分片不完整。可以拖到其他位置继续播放。', retryable: false })
          }
          return
        }
        if (cursorBeforeSeek === null) await evictBefore(time - stream.segmentSeconds)
        if (await append(next + 1)) next += 1
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof FragmentReadError) {
        const fragment = error.fragment ? `第 ${error.fragment} 个录像分片` : '录像初始化分片'
        reportProblem({ message: `${fragment}暂时无法读取。可以重试或拖到其他位置。`, retryable: true })
      } else fail()
    } finally {
      filling = false
    }
  }

  function seek(position: number): void {
    if (!started) return
    seekToTail = position >= stream.duration - 0.005
    if (seekToTail) video.pause()
    const absolute = seekToTail ? Math.max(start, end - tailTolerance) : Math.max(start, start + position)
    video.currentTime = absolute
  }

  async function open(): Promise<void> {
    try {
      for (const type of stream.mimeTypes) {
        const buffer = source.addSourceBuffer(type)
        buffer.timestampOffset = start - stream.start
        buffer.appendWindowEnd = end
        buffers.push(buffer)
      }
      source.duration = end
      ready = true
      await fill()
    } catch {
      fail()
    }
  }

  source.addEventListener('sourceopen', () => void open(), { once: true, signal })
  video.addEventListener('seeking', () => {
    if (!started) return
    const time = Math.max(start, video.currentTime)
    if (time >= Math.min(end, video.duration) - 0.005 && !seekToTail) {
      seek(stream.duration)
      return
    }
    if (video.currentTime !== time) {
      video.currentTime = time
      return
    }
    if (time !== loadingSeek) {
      if (problem) reportProblem(null)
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
  video.addEventListener('loadeddata', () => {
    firstFrameLoaded = true
    clearTimeout(firstFrameTimer)
  }, { once: true, signal })
  video.src = url

  return {
    seek,
    retry() {
      if (!problem?.retryable) return
      reportProblem(null)
      void fill()
    },
    dispose() {
      clearTimeout(firstFrameTimer)
      controller.abort()
      video.pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }
  }
}
