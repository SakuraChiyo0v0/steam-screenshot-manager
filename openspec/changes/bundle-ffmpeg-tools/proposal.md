## Why

现有 Steam 录像功能依赖系统能找到 FFmpeg，安装应用后播放还需要用户自行安装和配置工具。Windows 安装版和便携版应交付可直接用的媒体运行组件。

## What Changes

- Windows x64 安装版和便携版内置固定版本的 `ffmpeg.exe` 与 `ffprobe.exe`。
- 应用通过统一的媒体工具定位入口使用随包组件。开发环境可以使用预备好的组件，也可继续用本机工具。
- 构建核验源码归档和可执行文件哈希，随包提供原始许可证和来源说明，并随版本发布源码及构建脚本。
- 录像发现、选段和导出格式沿用现有行为。

## Capabilities

### New Capabilities

- `bundled-media-tools`：一致定位和验证随应用交付的媒体工具。

### Modified Capabilities

无。

## Impact

影响 Windows 打包、开发依赖准备和主进程的媒体进程调用。安装器体积随 FFmpeg 组件增加。沿用 `docs/architecture.md` 的进程边界。
