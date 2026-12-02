import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileStreamResponse } from '../../src/main/clip-media'

let folder: string
let file: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'ssm-clip-range-'))
  file = join(folder, 'clip.mp4')
  await writeFile(file, '0123456789')
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

function request(range?: string, method = 'GET') {
  return new Request('ssm-asset://clip-video/fixture', {
    method, headers: range ? { Range: range } : {}
  })
}

describe('剪辑视频的字节范围', () => {
  it.each([
    ['bytes=2-5', '2345', 'bytes 2-5/10'],
    ['bytes=7-', '789', 'bytes 7-9/10'],
    ['bytes=-2', '89', 'bytes 8-9/10']
  ])('为 %s 返回可寻址的 206 响应', async (range, content, header) => {
    const response = await fileStreamResponse(file, request(range))
    expect(response.status).toBe(206)
    expect(response.headers.get('accept-ranges')).toBe('bytes')
    expect(response.headers.get('content-range')).toBe(header)
    expect(response.headers.get('content-length')).toBe(String(content.length))
    expect(await response.text()).toBe(content)
  })

  it('HEAD 只返回文件长度，越界返回 416', async () => {
    const head = await fileStreamResponse(file, request(undefined, 'HEAD'))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('10')
    expect(head.body).toBeNull()

    const invalid = await fileStreamResponse(file, request('bytes=10-'))
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get('content-range')).toBe('bytes */10')
    expect(invalid.body).toBeNull()
  })
})
