# Audiobookshelf 兼容接口接入与验收

## 接入步骤

1. 在安装包含本次提交的 BookOrbit 后，确认账号能在网页端收听目标书库里的有声书。请先修改初始密码。
2. 参考[音流服务器设置](https://app.musiver.cn/docs/servers/audiobookshelf/)，在音流中添加 Audiobookshelf 服务器。在 BookOrbit 的 HTTPS 站点地址后加 `/api/v1/abs`，例如 `https://books.example.org/api/v1/abs`。反向代理须保留路径、授权头和 Range 请求。访问这个地址下的 `/ping` 可检查路由是否可达。
3. 填写 BookOrbit 本地用户名和密码，选择有声书库。无需再部署 Audiobookshelf，原有 Emby 音乐连接可以保留。此配置已在协议层验证，音流 Android 内的实际操作仍待联调。

## 范围与限制

- 基于 `synology-v3.13.0-r10105`（`2c82a872634cbf806e26af90c8fab0ee55fb7228`），应用代码为 `a3c5d25eedb0187d4307f68febc1cd8ce0c3459b`。交接提交仅补文档，没有新依赖或数据库迁移。沿用 3.13.0 官方功能和前次定开修复。
- 参考 [Audiobookshelf API](https://api.audiobookshelf.org/) 和[登录实现](https://github.com/advplyr/audiobookshelf/blob/master/server/Auth.js)，实现有声书所需的一组接口。支持本地密码登录、刷新、退出，兼容读取 `user.token` 的客户端和请求返回刷新令牌的客户端。禁用密码登录的站点、只使用单点登录的账号不能通过这个入口登录。
- 兼容会话的凭证与原生 API 分离。登录、撤销和权限沿用 BookOrbit，按当前账号过滤书库和内容。写请求要求 Bearer 凭证。播放器通过访问地址传递令牌时仅接受 GET 或 HEAD，反向代理日志应排除查询参数。
- 书目每页最多 100 本，最近进度最多 50 项。支持书名、作者、系列检索与封面读取。系列内只展示部分书目，完整列表按系列分页。不提供播客、RSS、封面尺寸转换或完整的 Audiobookshelf 管理功能。
- 使用音频原文件和 HTTP Range，播放器须能解码源文件。暂不支持 HLS 或服务端转码。全书时间按音轨和轨内位置换算，写入原有个人进度。旧会话与网页端的新进度冲突时返回 409，重新打开播放即可读取当前进度。
- 播放会话保存在内存，每人最多 8 个，全局最多 512 个，闲置 24 小时失效。服务重启后须重新打开播放，已保存的进度保留在数据库中。

## 验收记录

环境为 macOS、Node.js 24.22.0、pnpm 12.29.0、隔离的 PostgreSQL 18、测试账号与合成 M4B。未访问生产书库。

- 运行 Prettier、ESLint、`pnpm run verify:fast`、`pnpm run typecheck:server` 和 `pnpm run build:server` 通过。一次脱离项目配置的 TypeScript 检查达到默认堆上限，已使用仓库的类型检查命令复验。
- `pnpm --filter server test --maxWorkers=3` 通过 25,784 项，跳过 5 项依赖真实 qBittorrent 的复现测试。
- 在 `server` 下执行 `pnpm exec vitest run --hookTimeout=60000 --config vitest.config.e2e.ts`，选择下列 11 个套件。共 182 项分批验证通过，其中兼容接口 8 项，授权矩阵 48 项。覆盖匿名访问、跨库拦截、同库不同账号进度隔离、令牌轮换与撤销、书目、章节、封面、分段读取和原生进度更新。
  - `audiobookshelf`、`authorization-matrix`、`book-follow`、`jobs`、`book-api-contract`、`auth-session-security`、`opds-auth-catalog`。
  - `audiobook-media-delivery`、`audiobook-track-order`、`audiobook-chapter-revision`、`audiobook-chapter-write`。
- 书籍 API 测试准备超出默认时限，调整初始化时限到 60 秒。合跑结果为 173 项通过、9 项失败。任务中心和 OPDS 受共用库其他测试数据影响，分别使用独立迁移后的数据库复测，13 项和 23 项通过。章节写回测试在模块导入后才设置 FFprobe 路径，改在 Vitest 启动前设置 `FFPROBE_PATH`，独立复测 9 项通过。上述重测计入 182 项。
- 使用隔离库执行迁移、`pg_dump`、`pg_restore` 和再次迁移。用恢复库启动生产模式服务，健康检查通过，匿名书库请求返回 401。实际登录并读取封面，以 HTTP 分段读取两段 12 秒和 18 秒的 M4B，返回 206，FFmpeg 分别解码成功。进度从 11.5 秒更新到 16.25 秒，退出并重新登录后续播位置仍为 16.25 秒。接口测试另验证全书第 12 秒落在第二轨起点，第 16.25 秒对应第二轨 4.25 秒，原生端跳至 19.5 秒后旧会话不能覆盖。
- [音流 Android 2.0.2](https://github.com/liuyincs/musiver/releases/tag/v2.0.2-build.36) 已在独立模拟器安装并启动，停在首次隐私确认页。未代用户同意，未验证音流端登录、列表渲染、连续播放或真机续播。接口测试与 FFmpeg 解码不能证明音流实际行为。
- 本次只改服务端，沿用 [r10105 记录](FANQIE_FOLLOW_3_13_0_R10105.md)的网页回归结果。未重复执行客户端、朗读服务、图表或 PR 规则独立测试。没有构建 SPK、安装到 DSM 或改动线上环境。

## 平台版本说明

### 3.13

BookOrbit 3.13 群晖适配版基于 [BookOrbit](https://github.com/bookorbit/bookorbit)，支持群晖 DSM 的 Linux x86_64 环境。本项目以非商业目的维护和发布。

#### 新增功能

- 支持通过 Audiobookshelf 兼容接口浏览、搜索和直接播放书库里的有声书。网页端与兼容播放器使用同一份个人进度，可跨音轨定位并在重新登录后续播。

#### 安全与权限

- 使用原有本地账号和书库权限，兼容接口的令牌独立于网页端。请使用 HTTPS 连接，避免在代理日志中记录带令牌的完整地址。

#### 升级须知

- 无新增数据库迁移或依赖。连接地址为 BookOrbit 站点地址加 `/api/v1/abs`。暂不支持服务端转码、播客或单点登录。服务端已完成接口验证，音流 Android 实机兼容性待确认。
