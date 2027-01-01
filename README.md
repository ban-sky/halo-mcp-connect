# halo-mcp-connect

把 [DSH](https://github.com/deepseek-ai/deepseek-harness) 连接到 Halo 博客的 MCP 服务，让智能体直接搜索、阅读和撰写文章，管理页面、分类、标签、评论与附件。

```
DSH (MCP 客户端) ──HTTP──▶ Halo /mcp (MCP 服务插件) ──▶ Halo REST API
```

本仓库是一个 DSH bundle，包含三部分：

| 部分 | 文件 | 作用 |
| --- | --- | --- |
| 配置补丁 | `cordis.patch.yml` | 向 profile 插入 `mcp-halo`（`@deepseek-ai/dsh-mcp-client`）和本 bundle 的 Host 半身 |
| Host 半身 | `index.js` | 提供 `GET/POST /api/halo-mcp-connect/config`，校验参数并通过 `configEditor.edit()` 重写 `mcp-halo` 配置 |
| Client 半身 | `client.js` | 在「设置 → 插件 → halo-mcp-connect」页面渲染“Halo 博客连接”卡片（地址、密钥、重连） |

保存配置时 DSH 的 Loader 会重新应用 `mcp-halo` 条目，MCP 客户端随之重连并重新拉取工具列表——**不需要重启 `dsh web`**。

适配基线：**DSH 0.3.0-rc.5**（`package.json` 的 `dshVersion`；`engines.dsh` 为 `^0.3.0-rc.5`）。
插件自身版本独立递增，当前发布产物见 [Releases](https://github.com/ban-sky/halo-mcp-connect/releases)，
变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 前置条件

1. Halo ≥ 2.26，并安装 [MCP 服务插件](https://github.com/halo-dev/plugin-mcp-server)。
2. 在 Halo 控制台创建访问密钥：**插件 → MCP 服务 → 访问密钥 → 新建**。
   - 想写文章，需要勾选「允许全部工具」（或至少选中 `halo_create_post`、`halo_update_post`、
     `halo_set_post_publish_state`、`halo_recycle_post`、`halo_restore_post`）。
   - 密钥只在创建时显示一次，请立即保存。
3. 确认站点地址，MCP 端点为 `https://<你的站点>/mcp`。

## 安装

发布产物为 `halo-mcp-connect-1.4.0.tgz` 与 `halo-mcp-connect-1.4.0.tgz.sha256`，由
GitHub Actions 构建并上传到 [Releases](https://github.com/ban-sky/halo-mcp-connect/releases)。
请始终从 Release 下载，不要使用本地构建产物。

### 从 GitHub Release 下载安装（推荐）

```sh
gh release download v1.4.0 --repo ban-sky/halo-mcp-connect
# 或直接下载 tarball 与校验文件
curl -fLO https://github.com/ban-sky/halo-mcp-connect/releases/download/v1.4.0/halo-mcp-connect-1.4.0.tgz
curl -fLO https://github.com/ban-sky/halo-mcp-connect/releases/download/v1.4.0/halo-mcp-connect-1.4.0.tgz.sha256
```

校验（macOS / Linux）：

```sh
shasum -a 256 -c halo-mcp-connect-1.4.0.tgz.sha256
# 或
sha256sum -c halo-mcp-connect-1.4.0.tgz.sha256
```

安装到 `web` profile（桌面版把 `web` 换成 `desktop`）：

```sh
dsh plugin --profile web add /absolute/path/halo-mcp-connect-1.4.0.tgz
```

如果 `dsh` 不在终端 PATH 中，也可以在 DSH 会话里让 Agent 使用 `plugin_manager` 的
`install_bundle`，`target` 填 tarball 的绝对路径。安装后重启 `dsh web` 或重新加载应用窗口。

### 从本地目录安装

方式一：DSH Web 侧栏 → **插件** → 安装 → 选择本目录。

方式二：命令行安装到 `web` profile：

```bash
dsh plugin --profile web add /path/to/halo-mcp-connect
```

安装后刷新浏览器页面，让新的 Client 半身加载。

## 配置

打开 **设置 → 插件 → halo-mcp-connect**，在“Halo 博客连接”卡片里填写：

| 字段 | 说明 |
| --- | --- |
| 站点地址 | 可只填 `https://<你的站点>`，保存时会自动补成 `/mcp`；也接受完整端点 |
| MCP 访问密钥 | 只写不读：保存后回显“已保存密钥”，留空表示保持不变 |
| 清除密钥 | 勾选后保存会删除已保存的 `Authorization` |
| 保存并重连 | 先做一次 MCP 初始化探测，通过后才写入并等待工具重新注册，显示当前工具数量 |
| 重新读取 | 重新读取当前配置与工具数量 |

命令行等价方式（改 `$DSH_HOME/profiles/web/cordis.patch.yml` 后保存同样会触发热加载）：

```yaml
- id: mcp-halo
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: halo
    transport: streamable-http
    url: https://<你的站点>/mcp
    headers:
      Authorization: 'Bearer hmcp_xxx'
    toolCallTimeoutMs: 60000
```

## 可用工具

连接成功后，工具以 `mcp__halo__<name>` 的形式出现，共 69 个（取决于密钥授权范围）：

- 文章：`halo_list_posts`、`halo_get_post`、`halo_search_content`、`halo_create_post`、
  `halo_update_post`、`halo_set_post_publish_state`、`halo_recycle_post`、`halo_restore_post`
- 页面：`halo_list_single_pages`、`halo_get_single_page`、`halo_create_single_page`、
  `halo_update_single_page`、`halo_set_single_page_publish_state` 等
- 分类 / 标签：`halo_list_categories`、`halo_create_category`、`halo_update_category`、
  `halo_delete_category`、`halo_list_tags`、`halo_create_tag` 等
- 评论 / 回复：`halo_list_comments`、`halo_list_comment_replies`、`halo_set_comment_approval`、
  `halo_set_reply_approval`、`halo_delete_comment`、`halo_delete_reply`
- 附件：`halo_list_attachments`、`halo_get_attachment`、`halo_upload_attachment`、
  `halo_upload_attachment_from_url`、`halo_delete_attachment`
- 主题：`halo_list_theme_setting_groups`、`halo_get_theme_setting_group`、
  `halo_update_theme_setting_group`、模板列表 / 读取
- 其他插件：`PluginLinks__*`、`PluginMoments__*`

## 排障

- **插件页没有配置卡片**：确认 bundle 已启用且 `client.js` 被浏览器加载（刷新页面）；
  本卡片挂在 `plugins.bundle.config` 槽位，键为包名 `halo-mcp-connect`。
- **只有读工具**：密钥没放开写工具，去 Halo 控制台编辑该密钥并勾选「允许全部工具」，
  然后在卡片里点一次“保存并重连”。
- **保存后工具数没变**：MCP 服务端宣告 `tools.listChanged=false`，热重连会重新 `tools/list`；
  若仍为 0，检查地址、Token 与站点可达性，或在卡片里点“重新读取”。
- **401 / 连接失败**：保存时会先探测端点，401 会直接提示「密钥无效或未授权」且不会写入，
  此时在 Halo 控制台重新生成密钥再填一次即可。
- **卡片显示 0 个工具、MCP 客户端处于失败状态**：本版本保存时固定写入
  `failOnStartupError: false`，正常不会再把客户端条目“锁死”；若历史上已锁死，
  在插件页把本插件禁用再启用一次即可恢复，然后重新保存。

## 自动维护

- `update-dsh.yml` 每天 02:23 UTC（北京时间 10:23）及手动触发时查询 npm 上
  `@deepseek-ai/dsh` 的 `dist-tags.latest`，并用 `scripts/check-dsh.mjs` 校验插件依赖的
  DSH 公开 API 契约。
- 校验通过后，`scripts/version.mjs update-dsh` 将插件次版本号 +1，更新
  `package.json` 的 `version`、`dshVersion`、`engines.dsh`、README 和 CHANGELOG，
  随后提交、打标签 `v<插件版本>` 并推送，由 `release.yml` 构建并发布 Release。
- 校验失败时不提交代码，而是创建或更新标题为 `DSH <版本> compatibility check failed` 的 Issue。
- 本地等价命令：`npm run check:dsh`、`npm test`、`npm run verify`、`npm run pack`、
  `npm run check:artifact`、`npm run version:detect`、
  `npm run version:update-dsh -- --target <版本>`、`npm run version:notes`。

## 安全

- 本仓库的 `cordis.patch.yml` 不含任何 Token；真实密钥保存在 profile 的
  `cordis.patch.yml` 或本 bundle 的补丁里，请勿提交回仓库。
- 保存的密钥只写不读，Host 接口不会返回明文。
- 保存前会真实调用一次 MCP `initialize` 做连通性与密钥校验，校验失败不会落盘。
- 客户端条目固定以 `failOnStartupError: false` 运行，连接失败只会退化为 0 个工具，不会让条目失效。
- 只读场景不要勾选「允许全部工具」，按需授权更安全。
- 写操作会直接影响线上内容，智能体调用前请确认。

## 版本

当前适配 DSH 0.3.0-rc.5。版本历史与每版变更见 [CHANGELOG.md](CHANGELOG.md)。

## License

MIT © ban-sky
