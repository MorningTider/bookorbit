# BookOrbit 3.13.0 r10115 群晖升级中断恢复

2027 年 1 月 2 日。定开标签 `synology-v3.13.0-r10115`。相对 [r10114](LARGE_BOOKS_3_13_0_R10114.md)，[修复提交](https://github.com/MorningTider/bookorbit/commit/06c6436c62e1a4938295ce34bd55837d3ac4701f) 只变更 DSM 脚本、向导和测试。官方基线仍为 3.13.0，应用和迁移目录不变。

## 失败经过

DSM 从 10113 升级时成功停止服务、保存旧迁移摘要并移除旧程序。10114 的 `preinst` 调用 `Path.is_file()` 探测 PostgreSQL 18 的私有管理脚本。现场数据库套件为 18.6-10033，私有 bin 目录权限为 0700。该访问抛出 PermissionError，预安装返回 1。DSM 随后走安装入口重试，仍在同一步失败。原配置、升级记录和旧库仍在，迁移记录为 164 条。没有执行 0192。

预安装保留架构及 Python 版本检查。依赖版本由 DSM 的 `install_dep_packages` 检查，应用连接与迁移仍使用专用数据库账号。不要修改 PostgreSQL 的私有目录权限。

## 两种安装入口

- 如果 DSM 仍显示已安装，正常更新。按 [DSM 的脚本环境变量](https://help.synology.com/developer-guide/synology_package/script_env_var.html) 识别 `UPGRADE`，由 `postupgrade` 验证旧账本并迁移。
- 如果 DSM 只显示「安装」，先保留原数据库、套件私有目录及书库的可恢复备份，确认原存储空间已挂载。选择同一存储空间和同包 ID 的修复包，勾选「恢复中断的升级」。向导只提交恢复标志。若未出现该选项，核对包版本与随包向导，避免按全新安装填写新库。
- 重新安装时，`postinst` 识别恢复标志或留存的 `upgrade-guard.json`，检查 `service.json` 和升级记录并运行与正常升级相同的策略。缺失所需文件、起点未验收或实际账本不匹配时停止。保留原文件和日志，禁止手写迁移记录、伪造凭证或重置数据库。

## 平台必须复核

保留 [10113](FOLLOW_RELIABILITY_3_13_0_R10113.md) 对应旧包作为实际演练起点。候选包须有绑定本轮载荷的验收凭证，`previousMigrationCounts` 中旧指纹 `f6a649bcec66ed390ed85c8d4978993aea23fc47af2d7368388bc5da97208740` 对应 164 条。目标指纹 `00e84106757c65de9a03ca177cdc436bc38c52796af255b8db824d99d898dc35` 对应 165 条。仅从 10114 演练会漏掉 0192。

按[平台升级检查](SYNOLOGY_PLATFORM_BUILD.md#原位升级的发布检查)核对实包和普通账号四个安装升级钩子。成功恢复后核对本次 `schema-upgrade-result.json` 的提交、迁移摘要、`databaseChecked=true` 和 `verifiedMigrations=165`，复查 DSM 服务、健康接口、旧账号、书目和文件编号、进度、配置与字体。回退需要配套备份。

## 开发侧验证

- 在原 DSM 使用普通 BookOrbit 套件账号单独执行新旧 `preinst`。旧版复现权限错误，新版退出 0。只读确认旧配置与备份相同，书库根目录可读。未安装实包、修改权限或写生产库。
- macOS、Node 24.22.0、PostgreSQL 18.4、pgvector 0.8.7。使用 `python3 -B` 逐一运行 `scripts/synology/native/*.test.py` 匹配的 25 个测试文件，共 265 项通过。`verify-native-upgrade.py` 的 8 项模拟检查通过。`node --test scripts/synology/native/installation-wizard.test.cjs` 通过 2 项，覆盖向导源码和内嵌版本一致性、选择恢复和切回初始化。改动脚本语法、向导 ESLint、Prettier、`pnpm run lint:check` 和 `git diff --check` 通过。
- 使用 10113 的迁移目录和未变化的迁移程序建立临时旧库，插入合成数据。用 `pg_dump -Fc` 备份并用 `pg_restore --exit-on-error` 恢复到独立库。运行实际 `preupgrade`、旧版卸载钩子、`postinst` 与正常升级的 `postupgrade`，以受限数据库角色执行编译后的迁移。临时验收文件仅用于本机测试，未随源码交付。
- 缺少验收文件时重装停止，迁移仍为 164 条。恢复安装与常规升级均从 164 条增至 165 条，GitHub 文件大小列变为 bigint。重复执行均未重跑迁移。书库、目录、书目、文件、元数据、进度、阅读会话、GitHub 仓库和索引、用户共 10 张表的样本摘要保持一致，配置、密钥与应用数据样本未变。另在空库验证初始化。三个场景的生产模式服务健康接口均返回 200 且数据库正常。
- 本次未修改前后端业务逻辑，未重跑整仓业务测试。向导使用模拟 DSM 组件验证。真实套件构建、安装、用户账号登录、旧书可读性与任务重试均待实包验收。

## 平台版本说明

### 3.13

BookOrbit 群晖适配版基于 [BookOrbit](https://github.com/bookorbit/bookorbit)，支持群晖 DSM 的 Linux x86_64 环境。本项目以非商业目的维护和发布。

#### 问题修复

- 修复 PostgreSQL 18 套件保护私有目录时 BookOrbit 安装或更新失败的问题。
- 支持在升级中断后通过安装向导恢复原配置并继续数据库迁移。

#### 升级须知

升级前备份数据库、应用数据和书库。如果升级中断后只显示「安装」，请选择原存储空间并勾选「恢复中断的升级」。恢复需要保留原配置和升级记录。
