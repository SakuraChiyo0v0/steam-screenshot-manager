import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { formatMediaTime, type SteamClipPlayback, type SteamClipSummary, type SteamMediaRange } from '@shared/steam-clip'
import { streamStart, streamSteamVideo, type SteamPlaybackProblem } from './steam-fragment-player'

export interface ClipPlaybackControls {
  previewRange: (range: SteamMediaRange) => boolean
  stopPreview: () => void
  seekTo: (seconds: number, pause?: boolean) => void
  position: () => number | null
}

export function ClipPlayback({
  ref, clip, prepared, initialTime, showProgress, onFallback, onError, onPosition, onReady, onPreviewChange
}: {
  ref: Ref<ClipPlaybackControls>
  clip: SteamClipSummary
  prepared: SteamClipPlayback
  initialTime: number
  showProgress: boolean
  onFallback: (position: number) => void
  onError: () => void
  onPosition?: (position: number) => void
  onReady: () => void
  onPreviewChange: (playing: boolean) => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const playback = useRef<ReturnType<typeof streamSteamVideo> | null>(null)
  const preview = useRef<{ end: number } | null>(null)
  const pendingFrame = useRef<number | null>(null)
  const [problem, setProblem] = useState<SteamPlaybackProblem | null>(null)
  const [position, setPosition] = useState(initialTime)
  const { stream, revision } = prepared
  const start = stream ? streamStart(stream) : 0
  const duration = stream?.duration ?? clip.durationSeconds ?? 0
  const fallback = useEffectEvent(onFallback)

  const relativeTime = (time: number) => Math.max(0, Math.min(duration, time - start))
  const seek = (element: HTMLVideoElement, time: number) => {
    if (stream) playback.current?.seek(time)
    else element.currentTime = time
  }

  const clearPreview = (element: HTMLVideoElement, pause: boolean) => {
    if (preview.current === null) return
    preview.current = null
    if (pendingFrame.current !== null) element.cancelVideoFrameCallback(pendingFrame.current)
    pendingFrame.current = null
    if (pause) element.pause()
    onPreviewChange(false)
  }

  const checkPreviewEnd = (element: HTMLVideoElement, mediaTime: number) => {
    const end = preview.current?.end
    if (end === undefined || element.seeking || relativeTime(mediaTime) < end) return
    clearPreview(element, true)
    if (end < duration - 0.005 && relativeTime(element.currentTime) > end) seek(element, end)
  }

  const seekTo = (time: number, pause = false) => {
    const element = video.current
    if (!element || element.readyState === 0) return
    clearPreview(element, true)
    if (pause) element.pause()
    setPosition(time)
    onPosition?.(time)
    if (Math.abs(relativeTime(element.currentTime) - time) >= 0.0005) seek(element, time)
  }

  useImperativeHandle(ref, () => ({
    seekTo,
    position() {
      const element = video.current
      return element && element.readyState > 0 ? relativeTime(element.currentTime) : null
    },
    stopPreview() {
      if (video.current) clearPreview(video.current, true)
    },
    previewRange(range) {
      const element = video.current
      if (!element || element.readyState < 2) return false
      if (preview.current !== null) clearPreview(element, false)
      const currentPreview = { end: range.endSeconds }
      preview.current = currentPreview
      onPreviewChange(true)
      seek(element, range.startSeconds)
      const watchFrame: VideoFrameRequestCallback = (_now, frame) => {
        pendingFrame.current = null
        checkPreviewEnd(element, frame.mediaTime)
        if (preview.current !== null) pendingFrame.current = element.requestVideoFrameCallback(watchFrame)
      }
      pendingFrame.current = element.requestVideoFrameCallback(watchFrame)
      void element.play().catch(() => {
        if (video.current === element && preview.current === currentPreview) clearPreview(element, false)
      })
      return true
    }
  }))

  useEffect(() => {
    const element = video.current
    if (!element) return
    if (stream) playback.current = streamSteamVideo(element, clip.id, revision, stream,
      () => fallback(Math.max(0, element.currentTime - start)), setProblem, initialTime)
    return () => {
      if (pendingFrame.current !== null) element.cancelVideoFrameCallback(pendingFrame.current)
      pendingFrame.current = null
      preview.current = null
      playback.current?.dispose()
      playback.current = null
    }
  }, [clip.id, revision, stream, start, initialTime])

  const updatePosition = (element: HTMLVideoElement) => {
    checkPreviewEnd(element, element.currentTime)
    const time = relativeTime(element.currentTime)
    setPosition(time)
    onPosition?.(time)
  }

  return (
    <>
      <video ref={video} className={stream || !showProgress ? 'clip-custom-timeline-video' : undefined} controls playsInline
        src={prepared.videoUrl} autoPlay={!stream} poster={clip.coverUrl ?? undefined} aria-label="Steam 视频播放器"
        onLoadedMetadata={event => {
          if (!stream && initialTime > 0) seek(event.currentTarget, Math.min(initialTime, duration))
        }}
        onLoadedData={onReady} onTimeUpdate={event => updatePosition(event.currentTarget)}
        onPause={event => clearPreview(event.currentTarget, false)}
        onEnded={event => clearPreview(event.currentTarget, false)}
        onError={stream ? undefined : event => {
          clearPreview(event.currentTarget, false)
          onError()
        }} />
      {stream && showProgress && <label className="clip-progress">
        <span>{formatMediaTime(position)}</span>
        <input type="range" min={0} max={duration} step={0.01} value={position}
          aria-label="播放进度" aria-valuetext={formatMediaTime(position, true)}
          onChange={event => seekTo(Number(event.currentTarget.value))} />
        <span>{formatMediaTime(duration)}</span>
      </label>}
      {problem && <p role="alert">{problem.message}</p>}
      {problem?.retryable && <button onClick={() => playback.current?.retry()}>重试读取</button>}
    </>
  )
}
