## Why

Steam 录像预读失败会打断已有缓冲。尾部缺片和拖到进度条终点也可能触发错误的播放结束或转换。兼容播放会为相邻小段重复写入相同的原始分片。

## What Changes

- 保留读取失败前的可播放数据，允许重试失败的分片和跳到可读取的位置。
- 检查音视频是否覆盖到结尾，提示尾部缺片，拖到终点时停在可解码画面。
- 内置 FFmpeg 的兼容播放直接读取原始分片。播放与导出继续遵守 `docs/architecture.md` 的主进程文件访问边界。

## Capabilities

### New Capabilities

- `steam-playback-recovery`：分片读取恢复、结尾判断和兼容播放的输入复用。

## Impact

涉及 Steam 录像播放和兼容转码。保留 Steam 来源只读及既有的 MP4 导出流程。
