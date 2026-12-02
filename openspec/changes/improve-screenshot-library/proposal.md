## Why

图库连续浏览、找图和跨电脑取回还有中断点，Steam 以外的截图需要统一管理。

## What Changes

- 大图连续翻页，按拍摄日期筛选，多选导出，并复制当前图片。
- 收录 WebP，生成可用的 AVIF、TGA 预览。
- 登记普通图片目录并只读扫描。
- 同步逐个核对备份地址的清单，提供手动取回入口。

## Capabilities

### New Capabilities

- `screenshot-library-workflows`：图片浏览、来源与跨设备取回。

### Modified Capabilities

## Impact

涉及图库查询、缓存、导出、来源登记和备份取回。沿用 docs/architecture.md 的文件路径边界及 docs/sync-protocol.md 的原件校验。Steam 写回的适用账号与格式沿用现有约定。
