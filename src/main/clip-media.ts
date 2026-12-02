import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'

function parseRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2]) || size === 0) return null
  if (!match[1]) {
    const count = Number(match[2])
    return count > 0 ? { start: Math.max(0, size - count), end: size - 1 } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start < size && start <= end ? { start, end } : null
}

/** 返回支持取消和范围请求的本机文件流。 */
export async function fileStreamResponse(file: string, request: Request, contentType = 'video/mp4'): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  }
  const handle = await open(file, 'r')
  let streamOwnsHandle = false
  try {
    const { size } = await handle.stat()
    const rangeHeader = request.headers.get('range')
    const range = rangeHeader ? parseRange(rangeHeader, size) : null
    const headers = new Headers({ 'Content-Type': contentType, 'Accept-Ranges': 'bytes' })
    if (rangeHeader && !range) {
      headers.set('Content-Range', `bytes */${size}`)
      return new Response(null, { status: 416, headers })
    }
    if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    headers.set('Content-Length', String(range ? range.end - range.start + 1 : size))
    const status = range ? 206 : 200
    if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers })

    const input = handle.createReadStream({ ...range, signal: request.signal })
    streamOwnsHandle = true
    const body = Readable.toWeb(input, {
      strategy: { highWaterMark: 128 * 1024, size: (chunk: Buffer) => chunk.byteLength }
    })
    return new Response(body as ReadableStream<Uint8Array>, { status, headers })
  } finally {
    if (!streamOwnsHandle) await handle.close()
  }
}
