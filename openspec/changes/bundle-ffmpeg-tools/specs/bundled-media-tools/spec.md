## ADDED Requirements

### Requirement: 随包媒体工具

Windows x64 生产安装版及便携版 MUST 含固定版本的 FFmpeg 和 ffprobe。构建 MUST 检查源码归档与所分发文件的校验值，并随包交付许可证和来源信息。公开版本 MUST 提供对应源码与构建脚本。

#### Scenario: 电脑上没有系统 FFmpeg

- **WHEN** 已安装或打开便携版且系统 PATH 不含 FFmpeg
- **THEN** 录像播放与导出 MUST 使用应用资源中的 FFmpeg 和 ffprobe 正常工作

#### Scenario: 随包组件确实缺失

- **WHEN** 安装应用的媒体工具缺失或可执行文件不完整
- **THEN** 应用 MUST 提示如何修复安装，而不是要求用户配置系统 PATH
