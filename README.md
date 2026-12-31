# yt-dlp Bridge Receiver

浏览器油猴脚本 [godscat/userscript.yt-dlp-bridge](https://github.com/godscat/userscript.yt-dlp-bridge) 的本机接收端：接收提交请求，按站点配置选择 yt-dlp 并把任务排队下载，同时提供一个只监听回环地址的 Web 管理界面。

发送端在独立仓库 [godscat/userscript.yt-dlp-bridge](https://github.com/godscat/userscript.yt-dlp-bridge) 中实现（本地 checkout 通常位于 `../userscript.yt-dlp-bridge`），HTTP 协议见其 [`docs/bridge-protocol.md`](https://github.com/godscat/userscript.yt-dlp-bridge/blob/master/docs/bridge-protocol.md)。本仓库只负责接收端。

## 功能

- 一次性 6 位配对码 + Bearer token 配对；token 只保存 SHA-256 哈希，不保存明文、不写日志。
- 按协议 v1 实现 `POST /api/v1/pair`、`POST /api/v1/submit`、`GET /api/v1/health`。
- SQLite 持久化任务队列与配对客户端；队列支持并发上限、等待上限、取消、历史查询和日志查看。
- 站点 profile：按 URL 主机名匹配，可覆盖下载目录、yt-dlp 可执行文件、Cookie 模式/文件、Referer 和额外参数。
- 内置 MediaDownloader 默认预设（最佳视频+音频、音频提取、144p–2160p 等），可全局或按站点选择；任务详情显示实际传给 yt-dlp 的完整参数。
- 把发送端传来的 JSON Cookie 转成 yt-dlp 需要的 Netscape 临时文件；支持 `merge` / `browser` / `file` / `none` 四种模式。
- TOML 配置（默认下载位置、默认 yt-dlp、Cookie 设置、站点 profile），Web UI 保存时会校验路径和可执行文件。
- Vue 3 + Vite Web UI：概览、配对与客户端管理、任务历史与日志、手动提交 URL、配置与运行时测试。
- 已下载任务可在浏览器内查看（视频/音频/图片等安全媒体内联，其他类型强制下载），并显示输出文件是否存在；支持一键清理已完成任务记录（不会删除磁盘文件）。
- 仅监听回环地址；提交接口与管理 Web UI 共用同一端口（默认 `17826`）。

## 环境要求

- Node.js 24 或更高版本（使用内置 `node:sqlite`）。
- pnpm 12.14.0（`packageManager` 已固定）。
- 一个可运行的 yt-dlp 可执行文件（Windows 上请使用 `.exe` 本体，而不是 `.cmd` 包装脚本）。ffmpeg、deno、aria2c 等依赖通过 `[ytdlp].extraArgs` 或站点 profile 的 `extraArgs` 显式传入，例如 `--ffmpeg-location`、`--js-runtimes`。

## 安装与启动

```powershell
pnpm install
pnpm build
pnpm start -- --data-dir "$env:LOCALAPPDATA\yt-dlp-bridge"
```

也可以直接运行构建产物：

```powershell
node dist\server\index.js --data-dir "C:\Users\<你>\AppData\Local\yt-dlp-bridge"
```

也可以从 GitHub Releases 下载 `yt-dlp-bridge-receiver-vX.Y.Z.zip`。解压后进入目录执行：

```powershell
pnpm install --prod
node dist\server\index.js
```

压缩包包含 `dist/server`、`dist/web`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`README.md` 和 `docs/`，需要 Node 24+ 与 pnpm 12.14.0。

打开 <http://127.0.0.1:17826>。首次启动会：

1. 创建数据目录和 `config.toml`（默认数据目录在 Windows 为 `%LOCALAPPDATA%\yt-dlp-bridge`）。
2. 创建默认下载目录（默认 `~/Downloads/yt-dlp-bridge`，Windows 即 `%USERPROFILE%\Downloads\yt-dlp-bridge`）。
3. 启动 HTTP 服务 `http://127.0.0.1:17826`（提交接口与管理界面共用）。

默认配置里的 yt-dlp 路径是 `yt-dlp`。如果它不在 PATH 中，概览页会显示提示，请在“配置”页填入完整路径并点击“测试运行”。

### 数据目录

```
<data-dir>/
  config.toml          # TOML 配置
  receiver.db          # SQLite（WAL），保存客户端 token 哈希和任务
  tmp/cookies/         # 任务专用 Netscape Cookie 临时文件
```

数据目录优先级：`--data-dir` > `YT_DLP_BRIDGE_DATA_DIR` 环境变量 > 平台默认目录。

## 首次配对

1. 在配套发送端（[userscript.yt-dlp-bridge](https://github.com/godscat/userscript.yt-dlp-bridge)，浏览器 ScriptCat 面板）打开 yt-dlp Bridge；首次使用可从其 [Releases](https://github.com/godscat/userscript.yt-dlp-bridge/releases) 下载 `yt-dlp-bridge.user.js` 安装。
2. 在接收端 Web UI 的“配对”页点击“生成配对码”。
3. 把 6 位配对码和提交地址（默认 `http://127.0.0.1:17826`）填入发送端并确认。
4. 配对成功后，在任意视频页点击发送按钮；任务会出现在“下载任务”页。

配对码 5 分钟内有效、只能使用一次，错误尝试有次数上限；重启接收端会让未使用的配对码失效。同一个 `clientId` 重新配对会替换旧 token。客户端的撤销在接收端“配对”页完成。

配对码在界面上以 3+3 分组显示；从页面复制时带空格也可以，接收端校验时会忽略空白字符。

## 配置说明

完整示例见 [`docs/config.example.toml`](docs/config.example.toml)。Web UI 的“配置”页会改写 `config.toml`（**不会保留手工注释**）；手工修改文件后需要重启接收端生效。监听地址和端口不在 Web UI 中提供修改。

### `[server]`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `submitHost` | `127.0.0.1` | HTTP 服务监听地址（提交接口与管理界面共用），只允许回环地址 |
| `submitPort` | `17826` | 提交接口与 Web UI 共用的端口 |

旧配置中的 `adminHost` / `adminPort` 仍会被读取但已废弃并被忽略，启动时会显示警告；删除这两个字段即可。

### `[download]`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `directory` | `~/Downloads/yt-dlp-bridge` | 默认下载目录 |
| `filenameTemplate` | `%(title).180B [%(id)s].%(ext)s` | 传给 yt-dlp `-o` 的文件名模板 |
| `maxConcurrent` | `2` | 并发下载数（1–16） |
| `maxPending` | `50` | 最多等待任务数（1–1000）；超过时提交返回 `429 QUEUE_FULL` |

### `[ytdlp]`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `path` | `yt-dlp` | 默认 yt-dlp 可执行文件；可写完整路径或 PATH 中的命令名 |
| `preset` | `""` | 默认 MediaDownloader 预设 ID；空值或 `none` 表示不使用 |
| `extraArgs` | `[]` | 所有任务都会追加的参数；也用于传 `--ffmpeg-location`、`--js-runtimes` 等 |
| `usePageReferer` | `true` | 未配置站点 Referer 时，把发送端 `pageUrl` 作为 `--referer` |

接收端固定传入 `--ignore-config --newline --no-playlist --encoding utf-8`，然后依次追加 `-P`/`-o`/`--cookies`/`--referer`、全局 `extraArgs`、选中的预设参数、站点 `extraArgs` 和 URL。`--encoding utf-8` 用于避免 Windows 下中文文件名在日志/输出路径中变成乱码；需要读取 yt-dlp 用户配置时，请通过 `extraArgs` 显式传参。

### `[cookies]`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `mode` | `merge` | Cookie 模式，见下表 |
| `file` | `""` | 全局 Netscape Cookie 文件路径；留空表示不配置 |

| 模式 | 行为 |
| --- | --- |
| `merge` | 文件 Cookie 为底，浏览器 Cookie 覆盖同 domain/path/name 的项；浏览器为空时使用文件 |
| `browser` | 只使用发送端传来的浏览器 Cookie |
| `file` | 只使用配置的 Cookie 文件 |
| `none` | 不使用 Cookie |

站点 profile 的 `cookieMode` 留空表示继承全局模式；`cookiesFile` 留空表示继承全局文件。

浏览器 Cookie 经校验后写入任务专用临时 Netscape 文件，yt-dlp 通过 `--cookies` 使用；任务结束、取消或接收端下次启动清理时删除。Cookie 内容不会写入任务数据库或日志。配置的 Cookie 文件不会被 yt-dlp 直接改写，也不会以原始路径传给 yt-dlp。

### `[profiles.<name>]`

站点 profile 按 URL 的 `hostname` 匹配：

- `example.com` 匹配 `example.com` 本身及其子域。
- `*.example.com` 只匹配子域，不匹配 apex。
- `*` 匹配所有主机。
- 多个匹配时：精确匹配优先，其次更长的域名后缀，再按 profile 名称排序取第一个。

| 字段 | 说明 |
| --- | --- |
| `match` | 主机匹配模式数组；省略时默认使用 profile 名称 |
| `downloadDirectory` | 覆盖默认下载目录；留空继承 |
| `ytdlp` | 覆盖默认 yt-dlp 路径；留空继承。可用于为抖音等站点固定兼容版本 |
| `preset` | 覆盖参数预设；留空继承全局，`none` 表示关闭全局预设 |
| `cookieMode` | 覆盖 Cookie 模式；留空继承 |
| `cookiesFile` | 覆盖 Cookie 文件；留空继承 |
| `extraArgs` | 追加在全局 `extraArgs` 之后的 yt-dlp 参数 |
| `referer` | 固定 Referer；留空时由 `usePageReferer` 决定 |

保存配置时接收端会检查 yt-dlp 可执行文件、Cookie 文件是否可读，并创建/检查下载目录是否可写；校验失败会拒绝保存并返回具体错误。

路径型配置可以使用绝对路径，也可以使用相对于 `config.toml` 所在目录的相对路径。

### MediaDownloader 预设

接收端内置了 MediaDownloader `configure.cpp` 的默认 `presetOptions`，按其运行时替换后的结果实现（分辨率过滤使用 `format_note*=Xp`，最佳音视频使用 `vcodec^=av`）。预设 ID 如下：

| 预设 ID | 说明 |
| --- | --- |
| `youtube-best-av` | 最佳视频 + 音频（MP4 / AV 优先，含 `bestvideo[ext=mp4][vcodec^=av]+bestaudio[ext=m4a]/.../best`） |
| `res-144p`、`res-240p`、`res-360p`、`res-480p`、`res-720p`、`res-1080p`、`res-1440p`、`res-2160p` | 指定分辨率的视频 + 最佳音频（`format_note*=Xp`） |
| `youtube-audio-mp3` | 仅音频，转 MP3 并嵌入封面 |
| `youtube-audio-only` | 仅音频，优先 M4A |
| `youtube-audio-thumbnail` | 仅音频并嵌入封面 |
| `other-best-av` | 最佳视频 + 音频（与上面相同的 `vcodec^=av` 格式串，即“Other Websites”默认项） |
| `other-audio-mp3` | 提取音频为 MP3（`bestaudio/worst` 回退） |
| `other-audio` | 提取音频并嵌入封面（`bestaudio/worst` 回退） |

选择规则：

- 全局 `[ytdlp].preset` 对所有未覆盖的站点生效；站点 `preset` 留空继承全局，填 `none` 关闭全局预设，填预设 ID 覆盖全局。
- 参数顺序为：全局 `extraArgs` → 预设参数 → 站点 `extraArgs`；后面的同名选项（如 `-f`）会覆盖前面的。
- 预设只包含 MediaDownloader 的内置默认项；其 URL 级默认参数、自定义 `presetOptions.json` 和引擎默认参数不会自动导入。自定义参数继续用 `extraArgs`（每行一个参数，例如 `-f` 单独一行、格式串单独一行）。
- 任务详情页会显示实际传给 yt-dlp 的完整参数（Cookie 路径显示为任务临时文件占位）。

示例：只想让抖音使用“最佳视频+音频”，而其他站点继续使用 yt-dlp 默认选择：

```toml
[profiles."www.douyin.com"]
match = ["douyin.com", "*.douyin.com"]
preset = "other-best-av"
```

## Web UI

- **概览**：运行状态、队列统计、接收端地址、当前下载目录与 yt-dlp 路径、配置警告。
- **下载任务**：任务历史、状态过滤、进度、取消/删除、日志与详情（输出文件、退出码、实际传给 yt-dlp 的参数、Referer）、手动提交 URL。
- 任务历史会显示已完成任务的输出文件是否仍存在；文件存在时提供“查看”按钮，文件不存在时只提示状态，不改变任务状态。“清理已完成”只删除已完成任务记录，不会删除已下载的文件。
- **配对**：生成/关闭配对码、查看已配对客户端、撤销客户端。
- **配置**：默认下载目录与文件名模板、并发与等待上限、yt-dlp 路径与运行时测试、默认/站点预设、额外参数、Cookie 模式/文件、站点 profile 编辑。

Web UI 只允许本机访问，没有登录认证；请勿通过反向代理、端口转发或其他方式把它暴露到局域网/公网。

## HTTP API 摘要

HTTP 服务（默认 `127.0.0.1:17826`，发送端提交接口、管理 API 与 Web UI 共用该端口）。

发送端提交接口：

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | 否 | 健康检查 |
| `POST` | `/api/v1/pair` | 配对码 | 校验配对码并保存 token 哈希 |
| `POST` | `/api/v1/submit` | Bearer token | 校验后入队并立即返回 `taskId` |

管理 API（仅本机，无登录认证）：

- `GET /api/admin/status`
- `GET/PUT /api/admin/config`
- `POST /api/admin/runtime/test`
- `GET/POST /api/admin/pairing/code`、`GET/DELETE /api/admin/pairing`
- `GET /api/admin/clients`、`DELETE /api/admin/clients/:id`
- `GET/POST /api/admin/tasks`、`GET/DELETE /api/admin/tasks/:id`、`POST /api/admin/tasks/:id/cancel`
- `GET /api/admin/tasks/:id/file`：仅限 `succeeded` 且有输出文件的任务；支持单段 HTTP Range，安全媒体内联预览，其他类型以 `application/octet-stream` 强制下载。
- `POST /api/admin/tasks/cleanup`：删除全部 `succeeded` 任务记录，成功响应 `data` 为 `{ "deleted": number }`，不会删除输出文件。

响应错误统一为 `{ "ok": false, "error": { "code": "...", "message": "..." } }`；管理 API 成功响应为 `{ "ok": true, "data": ... }`。

## 安全约束

- HTTP 服务只允许绑定回环地址（`127.x.x.x`、`::1`、`localhost`）；配置校验会拒绝 `0.0.0.0` 等非回环地址。
- token 只保存 SHA-256；关闭日志级别也不能恢复明文。
- Cookie 临时文件权限为 `0600`（POSIX），Windows 下继承用户数据目录 ACL；任务结束即删除。
- Cookie 不写入 SQLite、不写入日志；任务日志只包含 yt-dlp 输出。
- `extraArgs` 等价于执行 yt-dlp 的额外参数，请只配置可信内容。
- 任务文件访问只使用数据库记录的 `outputPath`，不接受客户端路径；只有白名单媒体类型使用 `inline`，HTML 等类型强制 `attachment` 下载。

## Windows 登录时自启（任务计划程序）

推荐“登录时运行”的任务计划，而不是常驻 Windows Service，便于使用当前用户的下载目录和配置：

1. 打开“任务计划程序” → “创建任务”。
2. 触发器：**登录时**（你的用户）。
3. 操作：启动程序
   - 程序：`C:\Program Files\nodejs\node.exe`（按实际 Node 路径）
   - 参数：`"<接收端仓库>\dist\server\index.js" --data-dir "%LOCALAPPDATA%\yt-dlp-bridge"`
   - 起始于：`<接收端仓库>`
4. 取消“只有计算机使用交流电源时才启动此任务”（按需），保持“仅在用户登录时运行”。
5. 启动任务后打开 <http://127.0.0.1:17826>。

需要先完成 `pnpm install && pnpm build`，并确保 Node 24 路径正确。任务计划不会自动更新代码，更新后重新运行 `pnpm build` 并重启任务即可。

## 开发与验证

```powershell
pnpm type-check
pnpm lint
pnpm test
pnpm build
pnpm check   # 以上四项依次执行
```

测试使用 Vitest；队列和运行时测试中依赖 `#!/bin/sh` 假脚本的用例在 Windows 上跳过，其余 API/配置/Cookie/预设测试跨平台。2026-12-25 在 WSL（Node 24.19.0）验证 44 项测试与真实进程冒烟；2026-12-26 增加 MediaDownloader 预设与完整参数展示后在 Windows（Node v26.13.0）验证 50 项通过、4 项 shell 用例跳过，WSL 隔离副本全量 54 项通过；2026-12-31 增加任务文件预览、文件存在检测与已完成任务清理后在 WSL 验证 9 个测试文件、59 项通过。

注意：`node_modules` 与平台相关（原生依赖会区分 Windows/WSL）。切换运行平台时如果遇到原生依赖加载失败，请在该平台重新执行 `pnpm install`。

## 发布

GitHub Release 由 `.github/workflows/release.yml` 在推送 `v*` tag 时自动创建。`package.json` 的 `version` 必须与 tag 一致（例如 tag `v0.1.0` 对应 `0.1.0`）。

```bash
# 修改 package.json 中的 version 并提交后
git tag v0.1.0
git push origin main v0.1.0
```

工作流会执行 `pnpm check`（类型检查、lint、测试、构建），然后创建 Release 并上传 `yt-dlp-bridge-receiver-v0.1.0.zip`。已经存在同名 Release 时，重新运行工作流只会覆盖上传压缩包。

## 已知限制与待验证

- 真实 Windows + ScriptCat 端到端已由用户确认（配对/提交/队列/UI/抖音下载）；本 WSL 沙箱无法复现真实浏览器操作。
- 抖音 403 已通过站点 profile 的 `ytdlp` 指向本地编译的 `douyin-fix` 版本解决（version `2026.10.26`）。该版本比旧默认 `2026.11.23` 旧，建议仅用站点 profile 覆盖；目前只实测了有限链接。默认运行时仍保持旧版本。
- 预设只包含 MediaDownloader 的内置默认项；URL 级默认参数和自定义 `presetOptions.json` 未自动导入，自定义参数请使用 `extraArgs`。
- 任务没有自动重试或断点续传。接收端重启时，正在运行的任务标记为失败，排队任务继续执行；如果排队任务缺少 Cookie 临时文件会失败并提示重新提交。
- Web UI 只支持本机访问，没有管理登录；远程访问需要先增加认证层。
- `[server]` 的地址/端口只能改 `config.toml` 后重启。

更多内部设计见 [`docs/architecture.md`](docs/architecture.md)。
