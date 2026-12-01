## Why

Steam 剪辑与截图来自同一批游戏记录，但当前图库只读取截图。项目在 `docs/evidence/real-data-structure.md` 第 4 节已记录实际剪辑的目录和分片格式，可先在后续独立试点验证浏览与导出。

## What Changes

- 增加独立的「Steam 录像」入口，在已保存剪辑和后台录像间切换，按游戏和账号筛选。
- 已保存剪辑使用 Steam 记录的起点和时长播放、导出。后台录像使用当前保留的时间范围选段预览和导出。
- 本次迭代覆盖 Windows 本地、单会话录像。Steam 继续负责录制，视频备份、写回 Steam 和实时播放录制中的数据留待后续。

## Capabilities

### New Capabilities

- `steam-clip-pilot`：只读发现本地剪辑与后台录像、预览并准确导出兼容 MP4。

### Modified Capabilities

无。

## Impact

新增剪辑页面、读取与转换模块、IPC 和媒体访问入口。既有截图数据模型、备份协议与首版范围维持原设计。媒体边界沿用 `docs/architecture.md` 第 7、8 节。播放与导出依赖本机 FFmpeg。
