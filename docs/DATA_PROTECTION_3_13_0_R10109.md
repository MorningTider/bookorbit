# BookOrbit 3.13.0 r10109 定开修复与升级验收

基于官方 `v3.13.0` 和定开 `synology-v3.13.0-r10108`。业务代码与测试见 [b5e649c1](https://github.com/MorningTider/bookorbit/commit/b5e649c1bdca5074becf3976c6dceca974c19ef1)。交接标签 `synology-v3.13.0-r10109` 另含验收文档。此次没有合并新的官方版本。

## 发现的问题与修复

- **重本归并**。跨库移动选“合并”和扫描认领外部移动的文件时，原判断可能把仅有评论、来源身份等关联的书当成空重本直接清理。[归并逻辑](../server/src/modules/book-consolidation/book-consolidation.repository.ts)现在检查书和文件的关联，命中时先归并再清理。替换任务同步更新书号和退役文件编号，保留原校验摘要。不会重建旧版已经删除的记录。
- **旧书名提示**。原查询校验了书库权限，但漏掉用户内容过滤。现在先核对编辑权限和书源开关，再在库内按账号、在库状态、来源及原书编号筛选，最多查 3 个可见编号。客户端与 `GET /api/v1/book-sources/title-hints` 仍使用 `libraryId`、`title` 和响应字段 `hints`。测试核对返回值和实际发起的目录查询，两者都不能包含被过滤作品。
- **原生启动**。旧版应用可读取的三个参数被原生启动脚本拒绝。新增参数校验，覆盖服务配置、安装断点恢复和旧容器配置迁入。默认值与设置方法见[原生套件配置](CUSTOM_AUDIO_READING.md#群晖原生套件配置)。

## 数据库和升级

在 macOS、Node 24.22.0、pnpm 12.29.0、PostgreSQL 18.4 上使用独立临时目录、数据库和合成数据。只通过本机专用套接字访问测试数据库。

1. 用 `pnpm db:generate index_duplicate_references` 生成 [0189](../server/src/db/migrations/0189_index_duplicate_references.sql)，仅新增 9 个索引。核对 3.7 至 r10108 的 15 个定开标签，历史账本、时间戳与 SQL 摘要逐项匹配当前前缀。
2. 空库执行 `pnpm db:migrate` 达到 162 条。有数据的 161 条旧库连续执行两次，最终仍为 162 条。用 `pg_dump -Fc` 备份旧库，再用 `pg_restore --exit-on-error` 在另一空库恢复至 161 条。分别比较升级前、升级后和恢复库的行数与内容摘要，9 张表均一致，涵盖书目 266、文件 332、元数据 264、评论 14、来源身份 23、导入复核 17、书源任务 17、阅读进度 2、上传会话 6。
3. 另用 [升级策略](../scripts/synology/native/schema-upgrade-policy.py)中的账本读取、起点检查与迁移函数调用编译后的 `dist/scripts/migrate.js`。分别从 r10106 的 157 条和 r10108 的 161 条升至 162 条，校验全部 SQL 摘要和时间戳。未审查的起点在正常升级和替换程序后的重试中均被拒绝。用恢复库再次核对上述 9 张表，数据一致。
4. 查询系统目录确认 9 个新索引有效。用 `EXPLAIN ANALYZE` 复查单本书的关联判断，文件进度分支未再出现哈希子计划。仅为检查索引可用性，在只读事务中关闭顺序扫描后核对 9 个索引路径。未做大规模生产库压测。

## 业务验证

- 最后一轮在同一临时库用 `pnpm exec vitest run --config vitest.config.e2e.ts --testTimeout=45000 --hookTimeout=60000` 指定以下 8 个 `.e2e-spec.ts` 文件。194 项全部通过，无跳过。包括 `book-move` 54 项、`book-merge` 25 项、`book-dock-ingest-finalize` 43 项、`authorization-matrix` 48 项、`import-review` 7 项、`source-discovery` 2 项、`book-follow` 1 项、`audiobookshelf` 14 项。独立 APFS 测试卷验证了 1 GiB 文件跨盘复制、哈希和进度，以及 3 GiB 文件空间不足的拒绝路径。
- 在 `server` 运行 `pnpm exec vitest run`，范围为合并、移动、导入复核、书源、评论、Audiobookshelf、扫描、脚本、数据库及内容过滤。111 个文件共 1,742 项通过。评论、书源任务、GitHub 书源与追更各用专用测试库。客户端 `pnpm exec vitest run src/features/book-source/` 通过 13 个文件共 100 项。
- [移动与扫描测试](../server/test/book-move.e2e-spec.ts)按两个入口逐一构造仅有一类引用的重本。最初 14 个场景有 12 个失败，随后扩展的历史别名、上传和版本组场景有 8 个失败。另补充 8 个仅有阅读偏好、朗读设置或位置的场景。保留书号、文件归属、原用户及具体数据均按场景断言。
- [书源接口测试](../server/test/source-discovery.e2e-spec.ts)使用实际 HTTP 路由、数据库和模拟番茄目录，覆盖编辑者、查看者、管理员、同名书、隐藏别名、缺失及处理中作品。未联系外部番茄服务。
- 原生脚本 `scripts/synology/native/*.test.py` 共 25 个文件、261 项通过。`verify-native-upgrade.py` 的 8 项模拟升级检查和 `node --test scripts/synology/native/installation-wizard.test.cjs` 的 1 项测试通过。另用编译后的 Node 配置模块核对缺省、显式参数和超时上下限 4 组输入。
- 复跑修正了测试依赖的管理员身份与阅读指南查询范围。使用登录令牌的实际用户，核对本次创建的三条导入记录。PDF 封面提取在原 20 秒等待阈值附近偶发超时，单独将该用例的等待调至 40 秒，保留对标题和封面文件的断言。应用超时设置未改。
- `pnpm run build:server`、`pnpm run build:client` 和 `pnpm run verify:fast` 通过。对服务端整目录执行格式化与 ESLint 时，排除了编译产物、外部 Foliate 文件和需保留指纹的历史快照。ESLint 使用更高的 Node 堆上限，新增快照单独核对格式。

## 平台交接与限制

开发侧只交付源码。按[原位升级检查](SYNOLOGY_PLATFORM_BUILD.md#原位升级的发布检查)在真实候选载荷上重新核验起点、迁移、HTTP 导入与读回，生成与最终提交、迁移目录和载荷清单绑定的 `schema-upgrade-acceptance.json`。本页不能替代该文件。不得复用 r10108 及更早的凭证。另验备份捕获、升级中断后重试、重启和原配置保留。

按 `schema-upgrade-policy.py` 的 `migration_digest` 算法核对源码目录。r10107 和 r10108 同为 `846334b6c05edc7c202a50b697a8841b7056ec922ee1c1c9d4d6281856103102`，本次为 `9279aeb78f3c4afbe805227ff26009ecde9d6e95c95101d3aff4971260fa0c72`。平台仍须以实际旧包和候选包中的文件计算并核对。

本轮未构建或上传 SPK，未操作生产书库。DSM 原位安装、套件源发布、真实设备播放及转码、真实书源下载待独立验证。此次为 3.13 的定开修复，未重跑所有官方功能和设备组合。

## 平台版本说明

BookOrbit 3.13 群晖适配版基于 [BookOrbit](https://github.com/bookorbit/bookorbit)，适用于群晖 DSM 的 Linux x86_64 套件。本项目以非商业目的维护和发布。

### 问题修复

- 跨库移动合并重本或扫描认领文件时，保留原书的评论、来源、导入记录、历史合并关系和阅读偏好。
- 群晖原生服务支持设置媒体地址前缀、转码开关和书源下载超时。沿用默认行为时无需修改配置。

### 安全与权限

- 番茄旧书名提示遵守书库权限与内容过滤规则。隐藏作品不会通过旧书名提示显示新书名或原书编号。

### 升级须知

本版新增数据库索引，升级前请确认数据库备份可用。安装后核对书目、阅读记录和服务配置。需要跨版本回退时使用与旧版匹配的数据库备份。
