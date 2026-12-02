## Why

手输起止时间让录像选段难以对准画面，Steam 已保存的剪辑也需要二次裁剪。把选段、预览和导出放在现有播放器里，用户可以边看边确认范围。

## What Changes

- 后台录像和已保存剪辑可在播放器里打开单段裁剪。
- 时间轴可缩放、平移和拖动起止点，可用当前播放位置标记或直接输入时间。
- 可单独预览选段，并将选段另存为 MP4。

## Capabilities

### New Capabilities

- `steam-clip-editor`：单段裁剪、选段预览和导出。

### Modified Capabilities

无。

## Impact

影响现有 Steam 录像播放器、剪辑导出和 `docs/architecture.md` 中的受限进程通信。保留现有整段播放和 Steam 原件。多段拼接、滤镜及写回 Steam 在本次范围之外。
