import { join } from 'node:path'
import { app } from 'electron'
import { resolveMediaTools, supportsD3d11va, verifyMediaTools } from '@core/media/ffmpeg-tools'

export function appMediaTools() {
  const directory = app.isPackaged
    ? join(process.resourcesPath, 'ffmpeg')
    : join(app.getAppPath(), 'build', 'ffmpeg')
  return resolveMediaTools(directory, app.isPackaged)
}

/** 独立于数据库和窗口，供打包产物自检。 */
export async function runMediaToolsCheck(): Promise<void> {
  try {
    const tools = appMediaTools()
    const [result, d3d11va] = await Promise.all([verifyMediaTools(tools), supportsD3d11va(tools)])
    process.stdout.write(`${JSON.stringify({ mode: 'check-media-tools', packaged: app.isPackaged, ...result, d3d11va })}\n`)
    app.exit(0)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    app.exit(1)
  }
}
