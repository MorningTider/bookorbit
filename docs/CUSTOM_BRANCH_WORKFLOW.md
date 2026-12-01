# 定制分支与上游同步流程

统一规则见[定制仓库开发与发布规范](CUSTOM_DEVELOPMENT_RELEASE_POLICY.md)。本文提供分支操作与上游同步细节，历史段落仅记录当时执行情况。

2026-12-01：长期定制开发分支统一为 `codex/bookorbit-custom`。当前已部署版本为3.11.0-10091，发布Tag为 `synology-v3.11.0-r10091`，完整证据见[3.11验收记录](UPGRADE_V3_11_0_ACCEPTANCE.md)。历史版本及分支清理见[发布记录](releases/README.md)。

## 当前分支状态

- 上游仓库：`https://github.com/bookorbit/bookorbit.git`
- 用户fork：`https://github.com/MorningTider/bookorbit.git`
- 长期定制开发分支：`codex/bookorbit-custom`，包含原 `codex/upgrade-v3.11.0` 的全部代码、部署记录和发布清单。
- 上游基线：`v3.11.0`，对应提交 `17ffd73efc41bfe7d471204799f5e4462a7c1b03`。
- 生产应用源码：`382d16139212bb41167a2d6163c9ee1a8b105f50`。长期分支可以包含后续文档或开发提交，不能把分支最新提交自动视为已发布版本。
- `main`及其他含独有提交的分支保留，不强推覆盖，不视为当前定制开发入口。

## 日常开发

```bash
git fetch origin
git switch codex/bookorbit-custom
git pull --ff-only origin codex/bookorbit-custom
git status --short --branch
```

`origin`指向用户fork，`upstream`指向官方仓库。普通代码推送只保存开发成果，不触发套件发布。上游同步使用官方正式Tag，不从上游main直接发布。

## 上游升级

1. 核对官方正式Release和Tag，记录提交、版本和改动。
2. 从长期定制分支创建临时分支，例如 `codex/upgrade-v3.12.0`，版本号仅为流程示例。
3. 在临时分支合并官方Tag，逐项适配定制功能，保留生产迁移历史。
4. 按 `UPGRADE_CHECKLIST.md` 完成代码、接口、权限、关键业务、构建和安装升级验证。
5. 验证通过后，将临时分支合入 `codex/bookorbit-custom`，保留完整历史，不重写已发布提交。
6. 在准确的发布提交创建独立定制Tag和正式GitHub Release。应用构建提交与打包提交不同的，分别记录。
7. 确认所有临时分支提交均被长期分支或明确归档引用保留，再删除临时升级分支。

## 发布依据

3.7至3.11的定制版本Tag使用 `synology-v<应用版本>-r<SPK修订号>`，与官方 `v3.x` Tag分开，不覆盖历史Tag或同版资产。

发布以我们的正式GitHub Release为准。平台只检测非草稿、非预发布的指定定制Release；普通推送及单独打Tag不自动发布。源码版本、通用安装能力、公开SPK分发和平台独立构建能力分别记录，不能因Release正式发布就将尚未通过的就绪标记改为true。

## 定制代码维护原则

- 每项定制尽量拆成可单独审查的提交，并在需求矩阵中记录状态和验证证据。
- 上游已实现同一功能时，优先评估移除定制补丁，避免长期重复维护。
- 上游修复单个问题时可以 cherry-pick 到升级分支；完整版本升级使用 tag 合并，不要用一串 cherry-pick 替代整版同步。
- 数据库 schema 变更必须按项目 Drizzle 规则生成迁移，不手写迁移 SQL。
- 前端 API、后端 DTO、共享类型和权限检查必须一起核对。
- 更新依赖前先检查 lockfile、Node/pnpm 版本、构建基础镜像和原生依赖。
- 不将 DSM 密码、SSH 密码、数据库口令、JWT 密钥、令牌、真实用户数据或私有日志提交进仓库。
- 合并后应重新确认自动刮削、TXT 扫描与转换、元数据匹配、封面展示、书源插件和群晖部署状态，不沿用旧版本的口头验证结论。

## 回滚

- 代码回滚：保留已验证的定制版本提交或部署 tag，创建回滚分支或回滚提交，不用强制重置共享分支。
- Docker 回滚：将 `APP_IMAGE` 设回已验证的精确版本 tag，并按部署文档重新启动。
- 数据库回滚：优先恢复升级前的数据库备份和对应应用版本。数据库主版本升级或 schema 迁移后，不能假定旧应用可直接打开新数据目录。
- SPK 回滚：先验证旧版本能否读取升级后的数据。若不能，必须恢复升级前的数据备份；不能只降级应用包而忽略数据库兼容性。

## 自用正式SPK

以scripts/synology/native/build-private-stable-spk.py作为自用正式入口，传入--stage、--lifecycle-report、--private-stable-readiness、递增的--revision和全新--output。真实生产收据的源码/清单/控制器/迁移必须与候选一致，不能将旧验收套在新应用源码上。需要重新验收时继续先走候选流程。安装通过DSM套件中心正常上传升级，前后核对配置指纹、实际版本、数据库健康与书籍访问。公开发行批准与自用稳定标记分开维护。

## 2026-11-10 上游核对

官方服务端最新正式版为v3.7.0，相比定制基线v3.5.0有97个上游提交。用户fork的main落后官方main89个提交，独有提交为0，可通过GitHub的Sync fork和Update branch保持上游镜像。定制分支与原生部署基线分别维护。

本轮完成版本与迁移清单核对，升级尚未执行。v3.7.0的重复书合并、书籍版本关联与现有验重、TXT转换文件归属需要联合回归。上游Drizzle账本141项，当前定制账本131项，存在同序号不同迁移，后续升级必须保留生产已执行迁移及其哈希，按项目生成器处理新增schema并单独验证原生升级。不能将两个账本直接拼接后作为可部署升级。

官方发布说明与迁移清单来源为https://github.com/bookorbit/bookorbit/releases/tag/v3.7.0和https://github.com/bookorbit/bookorbit/blob/v3.7.0/server/src/db/migrations/meta/_journal.json。Android上游最新正式版为v0.7.1，当前custom.7已基于该版。

群晖套件图标使用spk/package-icon.svg中与网页相同的Orbit标识，生成64px与256px PNG并随打包入口复制。图形路径来自现有pwa-icon-source.svg，背景固定为默认网页配色。未来修改图标时同步更新这两个尺寸并验证SPK归档内容及DSM页面。

## 2026-11-12 当前维护基线

服务端3.7升级已经完成，正式10044运行正常，逐项结果见UPGRADE_V3_7_0_ACCEPTANCE.md。保留生产131项迁移原文并追加两项生成迁移，实际账本133项。上面的2026-11-10段落记录升级前评估。

Android现已合并官方v0.8.0并维护29项定制清单，公共进度、智能书架和统计适配已通过真实群晖隔离API。Android包、签名、模拟器和手机待办在相邻bookorbit-android仓库单独维护。

## 2026-11-12 3.8升级进行中

官方v3.8.0已在upgrade/upstream-v3.8.0合并。定制功能逐项清单、兼容调整和本轮证据维护在[3.8验收表](UPGRADE_V3_8_0_ACCEPTANCE.md)。服务端19616项、前端8969项和原生207项回归通过，133项既有迁移保持原文。当前生产仍为3.7.0-10044，原生构建与群晖隔离迁移/业务验证完成后再升级。

## 2026-11-12 3.8自用正式升级完成

群晖已通过DSM升级为3.8.0-10046，普通套件账号原生运行，INFO无BETA。应用/打包源码fa057c70，服务端19624项、前端8969项、原生207项及插件14项通过。群晖隔离19项、正式生产14项与15张原表数据摘要通过，配置和原书库、阅读记录及字体保留。完整35项定制核对及本轮未重复执行的场景见[3.8验收表](UPGRADE_V3_8_0_ACCEPTANCE.md)。API密钥书库范围过滤和3.8新增146项中文文案已经合并。按照用户要求未创建数据库备份。
