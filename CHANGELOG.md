# Changelog

## 1.5.0 — 2027-01-02

### Changed

- Automatically adapted to DSH 0.4.0-rc.2 after the plugin contract checks passed: bumped `dshVersion`, `engines.dsh`, release links, and install examples.

## 1.4.0

- 适配 DSH 0.3.0-rc.5 基线：`package.json` 新增 `dshVersion: "0.3.0-rc.5"` 与
  `engines.dsh: "^0.3.0-rc.5"`；预检请求的 `clientInfo.version` 改为运行时读取
  `package.json`，自动升级插件版本后不会错位。
- 配置写入接口由 PUT 改为 POST，客户端与 README 同步；路由路径和业务行为不变。
- 修复工具计数：DSH 0.3.0-rc.5 的 `tools` 服务只提供 `getAll()`，现在优先调用
  `getAll()` 并兼容旧的 `schemas()`，保存后的工具刷新等待重新生效。
- 兼容 `ConfigEditor` 过期条目的新旧错误文案（`no longer available` /
  `no longer active`），保留失败条目自动禁用再启用的恢复行为。
- 新增本地维护脚本与 GitHub Actions：DSH API 契约检查、自动适配 DSH 最新版本、
  打包与产物校验、Release 发布，以及契约失败时自动创建或更新 Issue。

## 1.3.0

- 修复“无法保存”：保存前用候选地址与密钥真实调用一次 MCP `initialize`，
  401/403 提示“密钥无效或未授权”，404 提示端点不对，校验失败不写配置。
- 站点地址自动规范化：只填根地址时补 `/mcp`，去掉 hash。
- 固定写入 `failOnStartupError: false`：连接失败只退化为 0 个工具，不再把入口变成 failed 状态导致后续都无法保存。
- 入口处于 failed 时，保存会尝试通过插件管理器重启该条目并在成功后重试一次；
  仍失败则明确提示“先在插件页禁用再启用本插件”。
- 读取/清除 `Authorization` 时大小写不敏感；保存响应带回规范化后的地址，卡片同步更新。
- 客户端请求增加 20 秒超时，避免卡片一直转圈。

## 1.2.0

- 新增 Host 半身 `index.js`：`GET/PUT /api/halo-mcp-connect/config`，校验地址/密钥/超时并通过
  `configEditor.edit()` 持久化，走 Loader 热应用。
- 新增 Client 半身 `client.js`：在插件页 `plugins.bundle.config` 槽位渲染“Halo 博客连接”卡片，
  可填写站点地址与 MCP 密钥、清除密钥、保存并重连、重新读取。
- 保存配置即热重连并重新拉取工具列表，不再需要重启 `dsh web`。
- 修复插件页没有配置入口的问题（mcp-client 的 Config 没有 volatile 字段，无法生成通用表单）。

## 1.1.0

- 站点地址与 MCP Token 改为在 DSH 插件配置页填写，仓库内不再包含密钥。
- 新增 README、LICENSE 与安装/排障说明。

## 1.0.0

- 首个版本：通过 `@deepseek-ai/dsh-mcp-client` 连接 Halo MCP 服务。
