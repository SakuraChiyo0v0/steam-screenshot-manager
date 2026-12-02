/**
 * 稳定错误码与统一返回结构。
 *
 * 与 docs/architecture.md 第 7.1 节一致：code 是稳定标识，界面文案由 code 映射产生，
 * 不解析 message，也不依赖服务端返回文本判定结果。新增 code 只追加，不修改已有语义。
 */

export const ERROR_CODES = {
  /** 渲染层传入的参数类型或取值非法 */
  IPC_INVALID_INPUT: 'IPC_INVALID_INPUT',
  /** 路径不合法、与来源重叠或指向受保护目录 */
  LIB_PATH_INVALID: 'LIB_PATH_INVALID',
  /** 目标磁盘空间不足 */
  LIB_DISK_FULL: 'LIB_DISK_FULL',
  /** 本地发布后核对哈希不一致 */
  LIB_HASH_MISMATCH: 'LIB_HASH_MISMATCH',
  /** 数据库损坏或迁移失败 */
  LIB_DB_CORRUPT: 'LIB_DB_CORRUPT',
  /** 来源根目录不存在或不可读 */
  SRC_NOT_FOUND: 'SRC_NOT_FOUND',
  /** 来源目录权限不足或读取失败 */
  SRC_UNREADABLE: 'SRC_UNREADABLE',
  /** VDF/ACF/shortcuts.vdf 解析失败 */
  SRC_VDF_PARSE: 'SRC_VDF_PARSE',
  STEAM_GAME_NOT_INSTALLED: 'STEAM_GAME_NOT_INSTALLED',
  STEAM_LAUNCH_FAILED: 'STEAM_LAUNCH_FAILED',
  /** 已有同类任务在执行 */
  JOB_RUNNING: 'JOB_RUNNING',
  JOB_CANCELLED: 'JOB_CANCELLED',
  /** WebDAV 认证失败（401） */
  DAV_AUTH: 'DAV_AUTH',
  /** WebDAV 权限不足（403） */
  DAV_FORBIDDEN: 'DAV_FORBIDDEN',
  /** WebDAV 超时或断网 */
  DAV_TIMEOUT: 'DAV_TIMEOUT',
  /** WebDAV 触发限流（429） */
  DAV_RATE_LIMIT: 'DAV_RATE_LIMIT',
  /** 远端容量不足（507） */
  DAV_CAPACITY: 'DAV_CAPACITY',
  /** 返回登录页或非 WebDAV 响应 */
  DAV_NOT_WEBDAV: 'DAV_NOT_WEBDAV',
  /** 跨站重定向被拒绝 */
  DAV_REDIRECT_REJECTED: 'DAV_REDIRECT_REJECTED',
  CLIP_FOLDER_INVALID: 'CLIP_FOLDER_INVALID',
  CLIP_UNAVAILABLE: 'CLIP_UNAVAILABLE',
  CLIP_RANGE_INVALID: 'CLIP_RANGE_INVALID',
  CLIP_FFMPEG_MISSING: 'CLIP_FFMPEG_MISSING',
  CLIP_FFMPEG_BUNDLED_MISSING: 'CLIP_FFMPEG_BUNDLED_MISSING',
  CLIP_FFMPEG_ENCODER_MISSING: 'CLIP_FFMPEG_ENCODER_MISSING',
  CLIP_CONVERSION_FAILED: 'CLIP_CONVERSION_FAILED',
  CLIP_CANCELLED: 'CLIP_CANCELLED',
  CLIP_EXPORT_EXISTS: 'CLIP_EXPORT_EXISTS',
  CLIP_EXPORT_FAILED: 'CLIP_EXPORT_FAILED',
  /** 远端地址能连通，但路径不可用（前缀不对、目录不存在或不在放行范围内） */
  DAV_PATH_INVALID: 'DAV_PATH_INVALID',
  /** 备份地址当前取不到：盘没挂上、共享掉线、凭据失效 */
  BACKUP_TARGET_UNAVAILABLE: 'BACKUP_TARGET_UNAVAILABLE',
  /** 主进程未预期的内部错误 */
  APP_INTERNAL: 'APP_INTERNAL'
} as const

export type ErrorCode = keyof typeof ERROR_CODES

export interface ErrorCodeMeta {
  /** 面向用户的中文说明 */
  readonly message: string
  /** 是否属于可重试错误 */
  readonly retriable: boolean
}

export const ERROR_META: Readonly<Record<ErrorCode, ErrorCodeMeta>> = {
  IPC_INVALID_INPUT: { message: '请求参数不合法', retriable: false },
  LIB_PATH_INVALID: { message: '路径不合法或与来源重叠', retriable: false },
  LIB_DISK_FULL: { message: '目标磁盘空间不足', retriable: true },
  LIB_HASH_MISMATCH: { message: '文件内容与索引指纹不一致', retriable: false },
  LIB_DB_CORRUPT: { message: '数据库损坏或迁移失败', retriable: false },
  SRC_NOT_FOUND: { message: '来源目录不存在或不可读', retriable: true },
  SRC_UNREADABLE: { message: '来源目录读取失败', retriable: true },
  SRC_VDF_PARSE: { message: 'VDF/ACF 文件解析失败', retriable: false },
  STEAM_GAME_NOT_INSTALLED: { message: '在本机 Steam 找不到这个游戏的安装记录', retriable: true },
  STEAM_LAUNCH_FAILED: { message: '无法打开 Steam，请检查 Steam 客户端是否正常运行', retriable: true },
  JOB_RUNNING: { message: '已有同类任务正在执行', retriable: true },
  JOB_CANCELLED: { message: '任务已停止', retriable: true },
  DAV_AUTH: { message: '远端认证失败，请检查账号或应用密码', retriable: false },
  DAV_FORBIDDEN: { message: '远端权限不足', retriable: false },
  DAV_TIMEOUT: { message: '远端连接超时或网络中断', retriable: true },
  DAV_RATE_LIMIT: { message: '远端请求过于频繁', retriable: true },
  DAV_CAPACITY: { message: '远端容量不足', retriable: true },
  DAV_NOT_WEBDAV: { message: '该地址不是可用的 WebDAV 服务', retriable: false },
  DAV_REDIRECT_REJECTED: { message: '跨站重定向已被拒绝', retriable: false },
  CLIP_FOLDER_INVALID: { message: '请选择 Steam 录制目录，或其中的 clips / video 文件夹', retriable: true },
  CLIP_UNAVAILABLE: { message: '录像分片不完整、已被覆盖或已移动，请刷新列表', retriable: true },
  CLIP_RANGE_INVALID: { message: '请选择保留范围内至少 0.1 秒的有效片段', retriable: true },
  CLIP_FFMPEG_MISSING: { message: '开发环境缺少 FFmpeg。请按 README 的 Windows 打包说明准备工具，或将系统 FFmpeg 加入 PATH', retriable: true },
  CLIP_FFMPEG_BUNDLED_MISSING: { message: '应用的录像组件缺失或无法运行，请重新安装应用', retriable: true },
  CLIP_FFMPEG_ENCODER_MISSING: { message: '当前 FFmpeg 缺少 H.264 编码器，请使用包含 libx264 的版本', retriable: true },
  CLIP_CONVERSION_FAILED: { message: '无法生成完整视频，请检查录像分片、FFmpeg 和可用磁盘空间', retriable: true },
  CLIP_CANCELLED: { message: '已取消准备视频', retriable: true },
  CLIP_EXPORT_EXISTS: { message: '同名文件已存在，请换一个文件名', retriable: true },
  CLIP_EXPORT_FAILED: { message: '无法写入导出文件，请检查目标目录权限和可用空间', retriable: true },
  DAV_PATH_INVALID: { message: '远端路径不可用', retriable: false },
  BACKUP_TARGET_UNAVAILABLE: { message: '备份地址暂时取不到', retriable: true },
  APP_INTERNAL: { message: '应用内部错误', retriable: false }
}

export interface Ok<T> {
  readonly ok: true
  readonly data: T
}

export interface Err {
  readonly ok: false
  readonly code: ErrorCode
  readonly message: string
  readonly retriable: boolean
}

export type Result<T> = Ok<T> | Err

export function ok<T>(data: T): Ok<T> {
  return { ok: true, data }
}

export function err(code: ErrorCode, detail?: string): Err {
  const meta = ERROR_META[code]
  return {
    ok: false,
    code,
    message: detail ? `${meta.message}：${detail}` : meta.message,
    retriable: meta.retriable
  }
}

/** 核心层抛出的领域错误，携带稳定错误码。 */
export class AppError extends Error {
  readonly code: ErrorCode
  /** 原始细节（不含按错误码生成的那句固定文案），上层重抛时用它，免得前缀叠三层 */
  readonly detail?: string
  /** 服务端要求的重试等待（如 429 的 Retry-After），毫秒 */
  readonly retryAfterMs?: number

  constructor(code: ErrorCode, detail?: string, options?: { retryAfterMs?: number }) {
    const meta = ERROR_META[code]
    super(detail ? `${meta.message}：${detail}` : meta.message)
    this.name = 'AppError'
    this.code = code
    this.detail = detail
    if (options?.retryAfterMs !== undefined) {
      this.retryAfterMs = options.retryAfterMs
    }
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError
}

/** 把任意异常转换成统一错误返回，未识别的异常归为不可重试的内部错误。 */
export function toErr(value: unknown): Err {
  if (isAppError(value)) {
    // 用 detail 而不是 message：message 里已经带了错误码对应的那句文案，
    // 再拼一次就成了「远端路径不可用：远端路径不可用：…」
    return err(value.code, value.detail)
  }
  const detail = value instanceof Error ? value.message : String(value)
  return err('APP_INTERNAL', detail)
}
