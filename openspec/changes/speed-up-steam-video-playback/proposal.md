## Why

旧版在播放前把整个选段转成 H.264，并要求先填写后台录像的起止时间。真实 12 秒 4K 剪辑等待约 28 秒，较长的录像使用成本更高。

## What Changes

- 打开后台录像即播放完整保留区间。拖动时按需读取原始分片。
- 播放器无法解码原始录像时，后台录像按需转码小段，仍可播放和定位到完整保留区间。
- 选段输入只用于导出。导出沿用 H.264/AAC MP4、原分辨率和来源只读约束。数据路径遵守 `docs/architecture.md` 的主进程边界。

## Capabilities

### New Capabilities

- `steam-video-streaming`：按需播放 Steam 录像。

## Impact

影响 Steam 录像的默认播放范围、应用内部媒体来源与导出转换时机。
