## Why

拾光现有的游戏库从截图索引构建，打开应用后很难快速回到刚玩过的游戏，没截过图的游戏也无法浏览。将最近游玩和最近媒体放到首页，再把本地 Steam 游戏补进游戏库，可以沿现有的查看和播放入口完成这两类操作。

## What Changes

- 新增首页，显示继续游玩、近期游戏和可筛选的近期截图、剪辑、后台录像。
- 游戏库显示可从本地 Steam 识别的安装和游玩记录，无截图的游戏也可进入库，保留现有筛选和封面样式，增加按最近游玩排序。
- 本机 Steam 中已安装的游戏可从拾光发起启动，游戏条目沿用现有相册入口。

## Capabilities

### New Capabilities

- `steam-home-library`：首页、本地 Steam 游戏及游玩记录、游戏库浏览和启动。

### Modified Capabilities

本地图库索引和原截图查询沿用现有契约。

## Impact

影响 `docs/product-plan.md` 的图库流程、`docs/architecture.md` 的 Steam 来源和媒体协议、`docs/implementation-plan.md` 的验证范围。应用新增只读本地查询和限定的 Steam 启动调用。此次继续使用现有 Steam 录像的播放能力。Steam 登录、在线完整游戏库、存档、录像采集、远端数据协议与部署在本次范围之外。
