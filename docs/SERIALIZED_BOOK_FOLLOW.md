# BO-C11 连载书籍追更

2026-11-25 书籍 77 人工核实完成：《来自一位盗墓者的自传》的原始来源编号 6985246250434038815 当前对应《北派盗墓笔记》。本地正文 1856 章与来源标题、顺序全部对应，额外 spine 条目为简介、目录及卷标题页。已为 user_id=1、book_id=77、file_id=6538 保存人工核实的章节路径、来源编号和逐章哈希，并通过正常 API 检查成功。旧待处理已归档，pending=0，reviewReason=null，自动追更保持关闭。整本 EPUB SHA256 未变，书名和正文未修改，通用分册保护未放宽。群晖证据：book77-verified-baseline.json、book77-follow-before.json、book77-recheck.json。

2026-11-24 确认，列入需要随上游升级保留的定制功能。

## 当前状态

代码已实现，修复版来源提交 `3fb59465d2fa77d9b63c6fec92800fa23b9977e9`。群晖 PostgreSQL 18.6 原生隔离 20 项及 3.9.0-10068 正式书库只读接口 14 项通过，基于该证据生成无 beta 标记的 3.9.0-10069 自用正式包，已安装到群晖，最终 14 项接口复验全部通过，DSM 返回 beta=false、running。首个支持来源为番茄；其他来源尚未适配。周期追更默认关闭。

隔离验收使用受控来源样本，实际运行 HTTP 入库、定时调度、末章追加、完结停止、标签来源、旧章节字节和阅读记录保护，以及任务中心队列与历史查询。队列 SQL 常量已修正为有类型表达式，并补充真实数据库排序、翻页、用户隔离回归。生产验收书库为 124 本。升级期间原有 25 表中 8 表存在路径、系列和阅读记录等变化，不能宣称所有数据逐表不变；没有回滚这些变化。

验收期间观察到群晖另行重启，随后数据库未启动，已恢复 PostgreSQL 和 BookOrbit。任务没有执行 NAS 重启。重启后磁盘 I/O 较高，隔离启动耗时 135 至 214 秒；首次 180 秒超时后扩大隔离验收等待时间完成验证，此等待调整不改变产品代码。

## 已确认需求

- 来源明确完结时自动添加“已完结”标签，遵守标签字段锁。`book_tags.origin` 记录系统添加；用户原有或手动保存的标签保持 `manual`，来源更正只撤销系统添加的关联。来源未知不增删完结标签，其他标签保持。
- 新番茄下载入库后自动排入一次目录检查，不自动开启周期追更。历史书籍仅使用原始导入身份关联，不按同名书猜测。
- 状态为连载中、已完结、未知，独立于标签、体裁及个人阅读状态。保存来源状态、证据、获取时间和用户覆盖值，用户覆盖优先。
- 缺少状态显示未知，不根据长时间无更新、目录末章标题或标签猜测完结。已完结及未知默认不自动调度，允许手动检查。
- 来源由连载变为完结时，已订阅书籍先同步尚未获取的最后章节，再停止自动追更；同步失败保留失败记录。用户手动标为完结则立即停止后续调度。
- 使用原下载来源和来源书籍编号，不按书名猜测同名版本。保存文件 ID、章节稳定编号与 EPUB 路径、内容哈希及检查时间。
- 历史书籍先核实章节映射。分册、目录重编、缺少基准、删章、插章、重排及改名均进入待确认，不覆盖现有正文。
- 保留书目 ID、文件 ID、元数据、封面、阅读位置、书签、笔记及旧 EPUB 正文路径和定位锚点。文件提交使用已有锁、预期哈希和原子替换事务。
- 更新前保留每个书目/文件的最近一次 `previous.epub` 回滚副本，失败、取消、磁盘不足及并发编辑冲突不得破坏现有书籍；原子提交失败由既有事务恢复原文件，成功后的上一次文件供人工恢复。阅读位置使用原定位锚点，百分比可能随全文增长变化。
- 来源下载开关关闭后不得开始或重试正文下载；元数据查询与正文下载授权分别处理。

## 任务中心与调度

加入现有任务中心，类型为“连载追更”。检查目录、下载、校验、更新均有进度；目录矛盾进入“需要处理”，失败与成功保留历史。任务归属发起用户，后台重新核对账号及书库编辑、下载权限。

手动检查只查询更新，确认后才更新文件。自动追更仅调度明确开启的连载书。分页查询到期订阅、有界并发、同书活动任务去重，不能全量加载书库。应用重启恢复队列，提交结果不确定时先核对，不盲目重放。

## 来源边界

首个适配来源为番茄。其他章节来源需要逐项验证作品编号、稳定章节 ID、完整目录、访问边界及状态字段。GitHub 原文件仓库提供文件版本变化，不能将仓库修改日期作为小说连载状态。

番茄目录使用固定官方域名、有界响应及超时，只解析 JSON，不执行远端 JavaScript。校验作品身份、目录总数和章节唯一性。状态取明确状态标识，未核实的数字字段不猜测含义。

现有番茄下载器输出整本 EPUB，不能宣称网络层已支持仅下载新增章节。即使需要重新获取源文件，应用端合并仍须保持已有章节定位，界面如实说明。

## 上游升级必验

1. 状态共享契约、用户覆盖优先、未知和完结不自动调度。
2. 原来源身份及完整目录，历史书和分册不会误关联。
3. 下载开关、账号归属、书库编辑权限和后台权限撤销。
4. 队列持久化、取消重试、去重、有界调度和进程恢复。
5. 任务中心注册、分页计数、事件、操作权限和中英文文案。
6. EPUB 路径、锚点及书目、文件 ID 不变，阅读记录和元数据保持。
7. 源站修订、并发冲突、失败回滚、备份清理。
8. Drizzle 生成迁移、原生 SPK 迁移审查、隔离升级及实际阅读位置恢复。生产验收后才更新部署状态。

## 实现入口

- 共享契约：`packages/types/src/book-follow.ts`、`jobs.ts`。
- 服务：`book-follow.service.ts`、`book-follow.repository.ts`、`book-follow-worker.service.ts`，均位于 `server/src/modules/book-source/`。
- API：同目录 `book-follow.controller.ts`、`dto/book-follow.dto.ts`。
- 状态与章节：`book-follow-policy.ts`、`fanqie-follow-catalog.ts`、`book-follow-epub.ts`。
- 任务中心：`book-follow-job-source.ts`，导入现有 JobsModule，通过 JobChangesService 通知状态变化。
- 标签：`MetadataService.synchronizeCompletedTag()`，标签手动保存与自动标记共用书目行锁。
- 数据：`server/src/db/schema/book-follow.ts`、`metadata.ts`；Drizzle 生成 `0138_book_follow.sql`。
- 界面：`BookFollowCard.vue`、`useBookFollow.ts`，书籍详情页显示，中英文资源齐全。完成后通过现有 saved 事件刷新标签和文件信息；轮询失败后重试，不依赖手动刷新元数据。书库只读和来源禁用在界面同步限制操作。
- ZIP 流式写入公共工具：`server/src/common/utils/zip-rewrite.ts`，原 file-write 路径保留再导出。

## 本机验证

- 新增状态策略、官方目录解析、EPUB 追加、后台权限、调度、API 契约和 PostgreSQL 集成测试。
- 独立本机 PostgreSQL 16 临时数据库真实执行 Drizzle 迁移，验证任务并发、用户隔离、微秒游标分页、中断恢复、取消与文件提交互斥、下载器占用后重新排队以及手动标签保护。此结果不代替群晖 PG18 验收。
- 相关书源、元数据、文件写入、原子替换和任务中心后端回归；既有另外两组专用数据库测试因未配置它们的测试库而跳过，新增追更数据库测试已实际执行。
- 前端书源和任务中心相关测试通过，类型检查、ESLint、25 份语言资源校验和样式令牌检查通过。
- 只读样本核对：本地保存的《清明上河图密码》原全集 EPUB 与番茄官方页面目录对应，源目录 396 章、映射 396 章，状态为明确“已完结”。没有改写或重新导入该书。
- EPUB 合成样本验证新章同时进入导航与正文，旧章节字节、路径及锚点、原元数据保持；修订、重排、共享资源变化与分册标题不匹配均拒绝自动合并。

常用检查命令：

```sh
pnpm --filter @bookorbit/types build
pnpm --dir server exec tsc --noEmit -p tsconfig.build.json
pnpm --dir client exec node --max-old-space-size=6144 ./node_modules/vue-tsc/bin/vue-tsc.js --build tsconfig.app.json tsconfig.node.json tsconfig.vitest.json
pnpm --dir server exec vitest run src/modules/book-source src/modules/metadata/metadata.service.test.ts src/modules/upload/atomic-file-replacement.test.ts src/modules/file-write/formats
pnpm --dir server exec vitest run src/modules/jobs
pnpm --dir client exec vitest run src/features/book-source src/features/jobs/lib/job-copy.test.ts src/features/jobs/lib/jobs-filter.test.ts
pnpm --dir client validate:locales
pnpm --dir client validate:styles
```

追更数据库测试需先设置 `BOOK_FOLLOW_TEST_DATABASE_URL`，只接受 localhost 或 127.0.0.1 上名为 `bookorbit_follow_test` 的隔离库，不可指向正式数据库。前端检查逐一构建 app、node 和 vitest 项目，使用仓库脚本同等的 6GB 堆限制，避免只检查无源文件的根引用配置。

## 2026-11-25 完结状态与待处理任务修复

来源提交 4d8dfe63 包含此前 861261e3 的状态修复及界面折叠。来源状态、证据和检查时间在目录映射及访问限制校验之前保存，正文仍受原校验保护。已完结默认收起设置，状态和需要核对的提示保留，有新增章节或活动任务时展开。

任务中心将受限章节独立显示为 restricted 原因，避免笼统提示章节或文件变化。同一用户同一订阅重新核对成功后，旧 needs-you 记录进入 cancelled 历史，原错误内容保留；未完成或失效 worker 不能清理旧记录。仍存在的限制不伪装成已处理。

本机 PostgreSQL 及 worker 19 项测试通过，前端相关 6 项、类型检查、ESLint 和 Linux 原生构建通过。群晖原生 PG18 受控样本隔离 22 项通过，含受限状态保留和成功核对归档。安装验收包后正式接口 14 项通过，书库 124 本。实际对书籍 183《追凶神探》执行一次 check：sourceStatus=completed、effectiveStatus=completed、任务因受限保持 needs-you，未请求正文更新。

最终交付正式包 3.9.0-10071，SHA256 eebed10005853bcd24dc3417d7ec5b20271cc9d365ff6ea75bd4d2d9a8d98486。已安装到群晖，DSM 确认 beta=false、running、installReboot=false；最终正式接口 14 项全部通过。

## 2026-11-25 第二轮修复待部署

来源提交 29903698：确认已完结且未开启追更的手动 check 仅确认来源状态、清理旧提醒，不建立正文映射、不因目录限制产生 needs-you。界面说明完结不自动追更、未知须先检查，并明确来源状态不等于本地全文完整性验证。目录解析保存逐章 restricted 标记，仅在更新新增章节时检查相关限制，旧章节限制不再一票阻断；缺少逐章标记的旧适配结果仍保守阻止下载。

同一用户同一订阅的新 needs-you 会将旧 needs-you 移入 cancelled 历史，保留原错误，避免重复提醒累积；成功检查仍归档旧记录。验证：worker 与目录解析15项、本机专用 PostgreSQL11项、前端相关6项通过；ESLint、前端类型检查和 Linux 原生构建完成。载荷 local/synology-native/stages/v39-follow-status-complete。

历史来源状态分批检查脚本 local/follow-20261124/backfill-source-status.py 已准备，仅针对听雨书斋 library_id=2 的原始番茄导入身份，每批25条，通过现有权限 API 保存并检查，跳过手动状态覆盖和正在自动追更的订阅，不请求正文更新。脚本尚未执行。

部署连接100.86.77.124:1022及192.168.50.235:1022均未连通，本轮不能记为已部署，生产仍为3.9.0-10071；历史书籍未补查，三个旧提醒未在生产清理。

## 2026-11-25 第二轮修复正式部署完成

3.9.0-10073 已安装，DSM 返回 beta=false、running、installReboot=false。Tailscale 上传中断后通过已授权内网192.168.50.235完成安装。来源29903698，原生PG18隔离22项、最终正式接口14项通过，书库124本。正式包SHA256：a5f051b574545009dd0aa2c3489b1008be59ea21113b0d3b0d78ab35dc2fbed3。

历史补查脚本已在新版本执行：25本原始番茄来源书，24本确认完结并正常完成检查，1本来源连载中，0失败、0未知、0跳过；全部autoEnabled=false，未请求正文更新。来源书籍183《追凶神探》的3条旧needs-you已归档为cancelled历史，新检查completed；184《追凶神探2》检查completed。

剩余bookId77《来自一位盗墓者的自传》保留1条needs-you，原因为文件书名与原来源不同，可能为分册或其他版本；未强行建立映射或改写正文。补查范围是library_id=2的原始番茄导入身份，不把无来源书或其他提供商条目据标签推断为完结。证据：local/follow-20261124/api-10073.json、backfill-source-status.ndjson、native-follow-status-report.json。
