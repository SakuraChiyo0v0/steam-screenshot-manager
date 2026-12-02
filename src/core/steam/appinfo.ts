/**
 * Steam 客户端应用缓存的离线名称和类型。
 *
 * 0x07564428 的键内联于 VDF，0x07564429 的键走文件末尾的字符串表。
 * 布局参考 https://github.com/xPaw/SteamAppInfo，并使用本机 Steam 缓存核对。
 */

import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBinaryVdf, type BinaryVdfObject } from './binary-vdf'

const INLINE_KEYS_MAGIC = 0x07564428
const KEY_TABLE_MAGIC = 0x07564429
const INLINE_HEADER_BYTES = 8
const KEY_TABLE_HEADER_BYTES = 16
/** 前 8 字节为 AppID 和条目大小，其余 60 字节是状态和校验信息。 */
const APP_ENTRY_HEADER_BYTES = 68

export interface AppInfoDetails {
  readonly name: string | null
  readonly type: string | null
}

function isObject(value: unknown): value is BinaryVdfObject {
  return typeof value === 'object' && value !== null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function extractDetails(entry: BinaryVdfObject): AppInfoDetails | null {
  const appinfo = entry['appinfo']
  if (!isObject(appinfo)) return null
  const common = appinfo['common']
  if (!isObject(common)) return null
  const name = nonEmptyString(common['name'])
  const type = nonEmptyString(common['type'])?.toLowerCase() ?? null
  return name || type ? { name, type } : null
}

function readKeyTable(buffer: Buffer, start: number): string[] | null {
  if (start < KEY_TABLE_HEADER_BYTES || start > buffer.length - 4) return null
  const count = buffer.readUInt32LE(start)
  let offset = start + 4
  if (count > buffer.length - offset) return null
  const keys: string[] = []
  for (let index = 0; index < count; index++) {
    const end = buffer.indexOf(0, offset)
    if (end < 0) return null
    keys.push(buffer.toString('utf8', offset, end))
    offset = end + 1
  }
  return keys
}

function parseAppInfo(buffer: Buffer, appIds?: ReadonlySet<string>): Map<string, AppInfoDetails> {
  const result = new Map<string, AppInfoDetails>()
  if (buffer.length < INLINE_HEADER_BYTES) return result
  const magic = buffer.readUInt32LE(0)
  let offset = INLINE_HEADER_BYTES
  let limit = buffer.length
  let keys: string[] | undefined
  if (magic === KEY_TABLE_MAGIC && buffer.length >= KEY_TABLE_HEADER_BYTES) {
    offset = KEY_TABLE_HEADER_BYTES
    limit = Number(buffer.readBigInt64LE(8))
    const table = readKeyTable(buffer, limit)
    if (!table) return result
    keys = table
  } else if (magic !== INLINE_KEYS_MAGIC) {
    return result
  }

  while (offset + 8 <= limit) {
    const id = buffer.readUInt32LE(offset)
    const end = offset + 8 + buffer.readUInt32LE(offset + 4)
    const start = offset + APP_ENTRY_HEADER_BYTES
    if (id === 0 || end <= offset + 8 || end > limit) break
    offset = end
    if (start >= end) continue
    const appId = String(id)
    if (appIds && !appIds.has(appId)) continue
    try {
      const details = extractDetails(parseBinaryVdf(buffer.subarray(start, end), keys))
      if (details) result.set(appId, details)
    } catch {
      // 缓存单条损坏或含未知类型时，继续读取其他应用。
    }
  }
  return result
}

/** 文件缺失或版本无法识别时，让调用者回退到安装清单或应用编号。 */
export async function readAppInfoDetailsForRoot(
  rootPath: string,
  appIds: ReadonlySet<string>
): Promise<Map<string, AppInfoDetails>> {
  const buffer = await readFile(join(rootPath, 'appcache', 'appinfo.vdf')).catch(() => null)
  return buffer ? parseAppInfo(buffer, appIds) : new Map()
}

export function readAppInfoNames(file: string): Map<string, string> {
  const result = new Map<string, string>()
  let buffer: Buffer
  try {
    buffer = readFileSync(file)
  } catch {
    return result
  }
  for (const [appId, details] of parseAppInfo(buffer)) {
    if (details.name) result.set(appId, details.name)
  }
  return result
}

export function readAppInfoNamesForRoot(rootPath: string): Map<string, string> {
  return readAppInfoNames(join(rootPath, 'appcache', 'appinfo.vdf'))
}
