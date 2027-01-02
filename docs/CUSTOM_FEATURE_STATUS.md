# 定制功能当前清单

## 合并官方版本时从这里开始

当前核对基线为官方 `v3.13.0`（`c79c0a58`）与长期分支 `bookorbit-custom` 的交接标签 `synology-v3.13.0-r10115`。版本号指源码，DSM 安装结果另见各次验收记录。

r10115 修复套件预安装依赖私有文件的问题，支持从「安装」入口恢复中断的升级。群晖普通套件账号实测新预检通过，完整安装及原库恢复待平台出包。见[中断恢复与验证](NATIVE_RECOVERY_3_13_0_R10115.md)。

r10114 取消按书籍总字节数拒绝上传、下载或交付的规则。见[大文件回归与升级说明](LARGE_BOOKS_3_13_0_R10114.md)。本次 DSM 预安装失败，尚未执行迁移 0192，原下载任务未重试。

r10113 修复首次检查失败后停更、旧章节编号误认、备份提前轮换和恢复后仍提醒等问题。见[五阶段验收与迁移记录](FOLLOW_RELIABILITY_3_13_0_R10113.md)。DSM 日志确认升级前运行 10113，数据库已执行到 0191。

r10112 修复自动追更成功后任务中心仍计入旧失败的问题。见[自动重试和任务中心回归](FOLLOW_RECOVERY_3_13_0_R10112.md)。本次不改数据库结构，群晖候选包待平台验证。

r10110 修复番茄分卷扉页被计入正文、追更无法追加多卷内嵌目录的问题。见[分卷回归及实书核对](FANQIE_VOLUMES_3_13_0_R10110.md)。群晖上的失败文件已只读核对，升级后的实际重试仍待验证。

r10109 补充了重本合并保护、番茄旧书名提示的内容过滤和群晖原生启动参数校验。见[该版修复与验证范围](DATA_PROTECTION_3_13_0_R10109.md)。这些改动尚未在群晖实机验证。

1. 用[升级清单](UPGRADE_CHECKLIST.md)生成逐项核对表。下表是维护入口，含定开功能、依赖的官方能力和部署兼容项。新增功能直接加行，按编号跟踪，不从最后一个编号推算范围。
2. 每行链接到代表性实现与回归入口。跨模块改动查[补丁索引](CUSTOM_PATCH_INDEX.md)，预期行为查[详细需求](CUSTOMIZATION_REQUIREMENTS.md)。测试链接不代表已覆盖整行或已在目标版本通过。
3. 将每项适配决定、实测证据和未验证范围写入本次升级报告，从[功能矩阵](CUSTOM_FEATURE_MATRIX.md)链接到报告。上游接管时记录替代实现及等价性验证，保留旧编号供回查。

沿用 [3.9 验收表](UPGRADE_V3_9_0_ACCEPTANCE.md)的子项编号。`BO-C11` 是后续单列的连载追更，`BO-C11a` 和 `BO-C11b` 沿用中文作者与头像的历史编号。三项分开核对。

## 仍需单独验证

- **合并与可见范围**。分别验证显式合并、跨库移动和扫描认领，尤其是只有一类关联记录的重本。用能编辑同一书库、内容范围不同的账号核对旧书名提示及发往番茄的请求。见[待验证场景](CUSTOM_FEATURE_MATRIX.md#待验证场景)。
- **外部系统和设备**。音流真机、转码模式进度回传、真实模型与邮件、受限书源和 Android 独立客户端分开记录。历史模拟器和替身测试只覆盖当时的条件。
- **群晖**。r10109 新增迁移 `0189`，r10110 仍为 162 条。平台须用真实候选包核对升级凭证、旧库迁移和重试，再验证[原生配置](CUSTOM_AUDIO_READING.md#群晖原生套件配置)在升级、重启后生效。r10107 的现场恢复与 r10108 的隔离回归仅覆盖当时版本。

## 按功能核对

[导入和书库](#导入扫描和书库) · [中文元数据](#中文元数据和作者) · [书源和下载](#书源下载与任务) · [追更和订阅](#追更和订阅) · [阅读和听书](#阅读听书与客户端兼容) · [界面和权限](#界面权限和网络) · [群晖和交付](#群晖原生运行和源码交接)

### 导入、扫描和书库

| 编号    | 核对项                 | 入口                                                                              | 回归                                                                              | 升级后核对                                                                                                           |
| ------- | ---------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| BO-C46  | 大文件上传、下载和交付 | [实现](../server/src/modules/upload/upload-storage.service.ts)                    | [验收](LARGE_BOOKS_3_13_0_R10114.md)                                              | 核对旧限额停用、分片恢复、大书入库和导出、跨卷临时文件清理、解压保护与 0192 索引字段。                               |
| BO-C01a | TXT 上传与编码         | [实现](../server/src/modules/metadata/lib/txt-decoder.ts)                         | [测试](../server/src/modules/metadata/lib/txt-decoder.test.ts)                    | 验证上传权限和 UTF-8、GBK、GB18030、UTF-16，检查乱码与不支持的文件。                                                 |
| BO-C01b | 扫描与目录组织         | [实现](../server/src/modules/scanner/lib/release-plan.ts)                         | [测试](../server/src/modules/scanner/lib/release-plan.test.ts)                    | 每文件一本和每目录一本都要测。根目录旧书保留原主文件编号，不能误并。                                                 |
| BO-C01c | 同书多格式             | [实现](../server/src/modules/scanner/lib/group-attached-formats.ts)               | [测试](../server/src/modules/scanner/lib/group-loose-txt-epub.test.ts)            | 转换、自写入、监控、定向和全量扫描后 TXT 与 EPUB 仍同书。混合音轨不能仅凭局部重合认领。                              |
| BO-C02a | TXT 转 EPUB            | [实现](../client/src/features/book/components/TxtConversionDialog.vue)            | [测试](../server/src/modules/metadata/lib/txt-to-epub.test.ts)                    | 核对编码与章节选项，保留源文件、已有 EPUB 和阅读记录，失败可重试。                                                   |
| BO-C13a | 验重策略               | [实现](../server/src/modules/import-review/import-policy.service.ts)              | [测试](../server/src/modules/import-review/import-policy.service.test.ts)         | 区分全局和书库策略、媒体类型、来源编号、ISBN、文件哈希和书名作者。显示匹配理由。                                     |
| BO-C13b | 导入复核               | [实现](../client/src/features/import-review/ImportReviewQueue.vue)                | [测试](../server/test/import-review.e2e-spec.ts)                                  | 上传、分片、暂存区、书源都能进入复核。新建、保留两本、追加和同格式替换分开授权，核对超时与用户隔离。                 |
| BO-C13c | 安全替换               | [实现](../server/src/modules/upload/import-file-commit.service.ts)                | [测试](../server/src/modules/upload/atomic-file-replacement.test.ts)              | 拒绝过期文件版本，失败回滚。成功后比对书目与文件 ID、元数据、批注和进度。                                            |
| BO-C15  | 大量文件与附件         | [实现](../server/src/modules/import-review/import-review.controller.ts)           | [测试](../client/src/features/import-review/ImportReviewDialog.spec.ts)           | 逐页选取已有附件，验证多音轨和同路径 TXT 确认，检查越权、只读和大目录性能。                                          |
| BO-C19  | 暂存区与请求入库       | [实现](../server/src/modules/book-dock/book-dock-import-review.service.ts)        | [测试](../server/test/book-dock-ingest-finalize.e2e-spec.ts)                      | 复核后继续入库，已批准的合并或保留两本不重复拦截。区分外部来源及内置豆瓣，追加和替换另验编辑权限。                   |
| BO-C20  | 系列、版本与合并拆分   | [实现](../server/src/modules/book-consolidation/book-merge-rules.ts)              | [测试](../server/test/book-merge.e2e-spec.ts)                                     | 区分系列分卷和版本。拆分、显式合并、移动合并、扫描认领和文件退役分别核对来源、导入引用、评论锚点、追更和进度。       |
| BO-C21  | 目标目录与历史错放纠正 | [实现](../server/src/modules/book-source/source-destination.ts)                   | [测试](../client/src/features/book-source/composables/source-destination.test.ts) | 书库多目录显式选择目标文件夹并保存 `folderId`，重试保留选择。拒绝跨库和只读，分开验证电子书与有声书的目录配置。      |
| BO-C45  | 既有书库拆分与路径迁移 | [实现](../scripts/synology/native/split-ebook-library.py)                         | [测试](../scripts/synology/native/path-migration-plan.test.py)                    | 在隔离副本预演拆分和路径映射，核对电子书与有声书归属、编号、哈希、元数据及阅读记录。历史迁移不随升级自动重跑。       |
| BO-C22  | 书库体检与移回         | [实现](../client/src/features/tools/library-care/LibraryCareView.vue)             | [测试](../server/test/library-care.e2e-spec.ts)                                   | 分批检查书目、个人记录、错放、缺失和未入库文件，先预览再整书移动。混合格式先拆分，拒绝跨库嵌套目录、符号链接和覆盖。 |
| BO-C23  | 文件保护与恢复         | [实现](../client/src/features/tools/library-care/RecoveryShelf.vue)               | [测试](../server/test/file-recovery.e2e-spec.ts)                                  | 开启保护后分别验证删除、合并和目录整理的恢复，冲突或文件已变时拒绝覆盖。文件恢复不回滚数据库。                       |
| BO-C24  | 新书入库分类           | [实现](../client/src/features/library/components/LibraryImportClassification.vue) | [测试](../server/test/import-classification.e2e-spec.ts)                          | 按库匹配书名、作者、路径、分类。补充分类、标签和系列时保留已锁字段，重试不重复写入。                                 |

### 中文元数据和作者

| 编号    | 核对项             | 入口                                                                                               | 回归                                                                                                    | 升级后核对                                                                           |
| ------- | ------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| BO-C03a | 中文书目检索       | [实现](../server/src/modules/metadata-fetch/providers/chinese-catalog/chinese-catalog.provider.ts) | [测试](../server/src/modules/metadata-fetch/providers/chinese-catalog/chinese-catalog.provider.test.ts) | 豆瓣、百度、番茄、起点和七猫分别验证搜索、候选相关性、来源、字段映射和失败回退。     |
| BO-C03b | 自动补全与来源标签 | [实现](../server/src/modules/metadata-preferences/metadata-preference-resolver.ts)                 | [测试](../server/src/modules/metadata/metadata.service.test.ts)                                         | 全局与书库覆盖、导入触发、并发、重试和锁定分别验证。来源分类追加标签时保留手动标签。 |
| BO-C03c | 封面匹配与补齐     | [实现](../server/src/modules/cover/cover.service.ts)                                               | [测试](../server/src/modules/cover/cover.service.test.ts)                                               | 核对占位图识别、候选选择、来源请求头、代理、失败回退、持久化和刷新。                 |
| BO-C11a | 中文作者检索       | [实现](../server/src/modules/authors/metadata/providers/chinese/chinese-author.provider.ts)        | [测试](../server/src/modules/authors/metadata/providers/chinese/chinese-author.provider.test.ts)        | 检查作者名和链接搜索、多来源优先级、来源不可用及后台补充通知。                       |
| BO-C11b | 作者头像与列表     | [实现](../server/src/modules/authors/authors.service.ts)                                           | [测试](../client/src/features/author/views/AuthorDetailView.spec.ts)                                    | 手动保存、异步落盘和失败重试后核对详情、列表缓存与头像显示。                         |

### 书源、下载与任务

| 编号    | 核对项             | 入口                                                                              | 回归                                                                                          | 升级后核对                                                                                                           |
| ------- | ------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| BO-C04a | 小说搜索与结果卡片 | [实现](../client/src/features/book-source/FanqieSourcePanel.vue)                  | [测试](../client/src/features/book-source/components/SourceDiscovery.test.ts)                 | 按书名、括号别名、部分名称和原书编号分别搜索。展示匹配名、网页名、作者、来源、可用详情及原书链接，按来源和编号去重。 |
| BO-C04b | 来源设置与权限     | [实现](../server/src/modules/book-source/download-source-policy.service.ts)       | [测试](../server/src/modules/book-source/download-source-policy.service.test.ts)              | 区分元数据和下载开关。核对上传、自助完成请求和目标书库权限，直接调用关闭的来源也应拒绝。                             |
| BO-C04c | 章节下载与规则     | [实现](../server/src/modules/book-source/chapter-rule-registry.service.ts)        | [测试](../server/src/modules/book-source/rule-chapter-source.test.ts)                         | 分别核对番茄下载器、起点公开免费卷和通用 JSON/CSS 规则。测试限流、取消、受限章节和实际可得范围。                     |
| BO-C05a | 下载队列与批量操作 | [实现](../server/src/modules/book-source/book-source-bulk.service.ts)             | [测试](../client/src/features/book-source/composables/useSourceJobBulk.test.ts)               | 分页、状态和结果跳转，批量重试与删除确认。仅记录、仅文件、两者都删分别检查归属与共享缓存。                           |
| BO-C05b | 持久任务与恢复     | [实现](../server/src/modules/book-source/book-source-job.repository.ts)           | [测试](../server/src/modules/book-source/book-source-worker.service.test.ts)                  | 同用户重复提交去重，租约过期后隔离旧执行者，重启后核对写入结果再重试，审核通过后接续追更。                           |
| BO-C05c | 进度、超时和取消   | [实现](../server/src/modules/book-source/download-idle-deadline.ts)               | [测试](../server/src/modules/book-source/tomato-runtime-guard.test.ts)                        | 按实际新增章节重置空闲期限，持续有进度时继续下载，无进展超时或取消时清理下载器子进程。                               |
| BO-C05d | 番茄章节缓存       | [实现](../server/src/modules/book-source/tomato-runtime.service.ts)               | [测试](../server/src/modules/book-source/tomato-runtime-download.test.ts)                     | 按作品隔离，重试复用前校验，清理过期缓存时跳过活动任务。其他来源的续传单独验证。                                     |
| BO-C06  | 请求直链续传       | [实现](../server/src/modules/book-request/fulfillment/direct-download.service.ts) | [测试](../server/src/modules/book-request/fulfillment/direct-download.service.test.ts)        | 测试 Range、ETag、Last-Modified、416、中断和远端版本变化，防止拼接不同文件。                                         |
| BO-C07a | 请求页书源插件     | [实现](../plugins/gutenberg/index.mjs)                                            | [测试](../plugins/internet-archive-comics/index.test.mjs)                                     | Gutenberg 与 Internet Archive 漫画分别检查检索、下载、命名、封面和入库，独立于小说页。                               |
| BO-C14  | 已入库和可能重复   | [实现](../client/src/features/book-source/composables/useFanqieAcquisition.ts)    | [测试](../client/src/features/book-source/composables/__tests__/useFanqieAcquisition.spec.ts) | 保留来源标识与已有书目跳转，区分明确和疑似命中，不能泄露不可见书库。                                                 |
| BO-C25  | GitHub 多仓库书源  | [实现](../server/src/modules/book-source/github-source.service.ts)                | [测试](../server/src/modules/book-source/github-source.service.test.ts)                       | 核对仓库配置、索引刷新、固定提交原文件链接、文件长度和 blob 身份，失败不入库。                                       |
| BO-C26  | 书源详情和预览     | [实现](../client/src/features/book-source/SourceBookPreview.vue)                  | [测试](../server/test/source-discovery.e2e-spec.ts)                                           | 筛选、作者作品、返回搜索、有限翻页、分页目录及公开试读，核对书源健康和受限提示。                                     |
| BO-C27  | 入库前完整性       | [实现](../server/src/modules/book-source/validate-source-epub.ts)                 | [测试](../server/src/modules/book-source/validate-source-epub.test.ts)                        | 核对包结构、阅读顺序与引用。番茄另验卷页识别、章数、空章、重复长正文及插图，异常不得直接判定成功。                   |
| BO-C28  | 任务中心与类型筛选 | [实现](../client/src/features/jobs/views/JobsActivityView.vue)                    | [测试](../client/src/features/jobs/views/JobsActivityView.test.ts)                            | 分别验证追更和下载的主题下拉框、URL 筛选、个人与全体权限、核对原因、失败角标、HTTP 码、重试后归档和恢复标记。        |

### 追更和订阅

| 编号   | 核对项               | 入口                                                                            | 回归                                                                               | 升级后核对                                                                                                                                                                                                   |
| ------ | -------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| BO-C11 | 单书追更与任务调度   | [实现](../server/src/modules/book-source/book-follow.repository.ts)             | [测试](../server/test/book-follow.e2e-spec.ts)                                     | 新订阅需确认连载和目标文件。默认关闭，可在入库时选择。按书设置 1 至 168 小时，默认 6 小时，手动检查不顺延，重启和并发不重复排队。首次失败保留待启用意愿，取消后不重开。                                      |
| BO-C29 | 增量追加与核对       | [实现](../server/src/modules/book-source/book-follow-epub.ts)                   | [测试](../server/src/modules/book-source/book-follow-epub.test.ts)                 | 先查目录，有新章才下载。验证提前重试、连续失败、分卷追加、改名改号、字数差异及下载中再更新。只追加新章，保留旧文、插图、元数据和定位，不确定时停写。验证合并后的正文、共享版本的原始章节编号和取消时的备份。 |
| BO-C30 | 完结、系统标签和角标 | [实现](../server/src/modules/book-source/book-serialization.service.ts)         | [测试](../server/src/modules/book-source/book-serialization.service.test.ts)       | 手动优先，来源未知不误清。核对连载与完结系统标签互斥、手工标签和锁保留。有来源才显示追更，完结且补齐末章、没有活动任务或待核对问题时隐藏。按用户和文件版本确认已读。完结证据与末章冲突时保留计划。           |
| BO-C31 | 我的追更             | [实现](../client/src/features/book-source/MyFollowsView.vue)                    | [测试](../client/src/features/book-source/composables/useMyFollows.test.ts)        | 筛选、分页、批量启停与检查、修正状态、失败重试、历史、目录对比、跳至首个新增章与原进度分别验证。筛选为空时继续跟踪已受理任务。                                                                               |
| BO-C32 | 作者与系列订阅       | [实现](../client/src/features/reading-subscriptions/ReadingSubscribeButton.vue) | [测试](../server/test/reading-subscriptions.e2e-spec.ts)                           | 新书和新卷入库才提醒，多重命中去重。订阅按用户隔离，失去访问权后不发送。                                                                                                                                     |
| BO-C33 | 追更通知和日报       | [实现](../server/src/modules/reading-subscriptions/reading-alerts.worker.ts)    | [测试](../client/src/features/reading-subscriptions/reading-subscriptions.test.ts) | 更新、失败与完结按偏好发送。站内、在线浏览器及日报邮件分开验证，重试不重复通知，切账号取消旧请求。实时提醒排除已恢复项，日报区分历史异常与待处理。                                                           |

### 阅读、听书与客户端兼容

| 编号    | 核对项             | 入口                                                                          | 回归                                                                       | 升级后核对                                                                                                         |
| ------- | ------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| BO-C02b | TXT 网页阅读       | [实现](../server/src/modules/reader/epub/txt-reader-cache.service.ts)         | [测试](../server/src/modules/reader/epub/txt-reader-cache.service.test.ts) | 核对编码、章节导航、位置、并发缓存及换文件后的失效。                                                               |
| BO-C07b | 多格式兼容         | [实现](../client/src/features/book/lib/book-formats.ts)                       | [脚本](../scripts/book-source/verify-browser-mainstream-formats.cjs)       | 逐项检查 EPUB、KEPUB、PDF、DjVu、MOBI、AZW、AZW3、FB2、漫画和 M4A 的导入、读取与下载，分别记录实测范围。           |
| BO-C12  | 共享中文字体       | [实现](../scripts/synology/native/reading-fonts-manifest.json)                | [测试](../server/src/modules/server-font/server-font.service.test.ts)      | 核对字体导入、中文名、共享开关、浏览器实际加载与升级保留。                                                         |
| BO-C16  | 共享评论           | [实现](../client/src/features/book/components/detail/tabs/CommentsTab.vue)    | [测试](../server/src/modules/book-comment/book-comment.service.test.ts)    | 网页发书评与回复、读章评段评，接口另测章评段评写入、锚点、幂等、分页、删除权限和合并后归属。                       |
| BO-C17  | 最近阅读格式和进度 | [实现](../server/src/modules/book/book.repository.ts)                         | [测试](../server/src/modules/book/book.repository.test.ts)                 | 校验辅助格式、向后阅读、文件定位、阅读会话和书架展示。音频秒数与电子书位置分开保存。                               |
| BO-C18  | Android 接口联动   | [实现](../packages/types/src/book-comments.ts)                                | [测试](../server/test/reader-format-delivery.e2e-spec.ts)                  | 另验登录、进度、评论和内容 Range。独立客户端的功能、流畅性、正式包和真机需在移动端仓库验收。                       |
| BO-C34  | 多级 EPUB 目录     | [实现](../client/src/features/book/components/detail/files/EpubTocDialog.vue) | [测试](../server/src/modules/epub-toc/epub-toc.test.ts)                    | 从文件页、阅读器和工具页进入，验证分组、最多 32 级分组、虚拟列表、树形预览、写回与阅读器展开收起。拒绝旧版本写入。 |
| BO-C35  | 音流兼容接口       | [实现](../server/src/modules/audiobookshelf/audiobookshelf.module.ts)         | [测试](../server/test/audiobookshelf.e2e-spec.ts)                          | 核对 `/api/v1/abs` 注册、登录与撤销、子路径、书库过滤、音轨排序、缺集、直放、范围请求及可选转码。                  |
| BO-C36  | 收听进度与书签     | [实现](../server/src/modules/audiobookshelf/abs-listening.service.ts)         | [测试](../server/src/modules/audiobookshelf/abs-playback.service.test.ts)  | 跨轨、暂停、重登、主动回退、迟到的进度、隐藏继续收听、个人书签、网页同步及时长统计。                               |
| BO-C37  | DeepSeek 预设      | [实现](../packages/types/src/ai-url.ts)                                       | [测试](../server/src/modules/ai/ai-url.test.ts)                            | 确认界面快捷入口、OpenAI Chat 兼容设置、地址校验、保存及重载，实际模型调用另验。                                   |
| BO-C38  | 已读回顾与人物关系 | [实现](../server/src/modules/reading-bridge/reading-recap.ts)                 | [测试](../server/test/reading-bridge.e2e-spec.ts)                          | 仅向获授权模型提交已读范围。无进度、未配置模型、文件被替换和切换用户时不能泄露内容。                               |
| BO-C39  | 电子书与有声书切换 | [实现](../server/src/modules/reading-bridge/chapter-match.ts)                 | [测试](../client/src/features/reading-bridge/ReadingBridgeCard.test.ts)    | 验证关联与双向章节定位。低置信度时手选，预览不改变进度，切换不强制同步百分比。                                     |

### 界面、权限和网络

| 编号    | 核对项               | 入口                                                                               | 回归                                                              | 升级后核对                                                                                                              |
| ------- | -------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| BO-C08a | 简体中文与动态信息   | [实现](../client/scripts/locale-configuration.mjs)                                 | [测试](../client/scripts/locale-catalog-validation.spec.mjs)      | 按[中文专项](CUSTOM_UI_LOCALIZATION.md)核对本地翻译目标、前后端语言包、ICU 参数、设置、图表、通知、动态错误和切换语言。 |
| BO-C08b | 权限和接口契约       | [实现](../server/test/e2e/authorization-matrix/route-inventory/routes-custom.json) | [测试](../server/test/authorization-matrix.e2e-spec.ts)           | 比对路由、共享类型和 DTO。验证未登录、普通用户、管理员、API 密钥读写、跨库和旧书名提示的内容过滤。                      |
| BO-C40  | 主题选择器和导航入口 | [实现](../client/src/components/ui/select/ChoiceSelect.vue)                        | [测试](../client/src/components/ui/select/ChoiceSelect.spec.ts)   | 检查任务中心「所有类型」、追更、书源、导入复核、建议输入框与工具入口。桌面和移动端测键盘、长路径、明暗主题与系统回退。  |
| BO-C41  | 书源与图片网络请求   | [实现](../server/src/common/utils/safe-fetch.ts)                                   | [测试](../server/src/common/utils/safe-fetch-transport.test.ts)   | 区分直连和代理，检查 HTTP/1.1、跳转、目标地址限制及来源专用图片请求头。                                                 |
| BO-C42  | 原生静态资源缓存     | [实现](../server/src/common/static-asset-cache.ts)                                 | [测试](../server/src/common/fastify-static-compatibility.test.ts) | 用同大小、相同归一化时间戳的新旧文件验证升级后不会继续显示旧页面。只有带指纹资源可长期缓存。                            |

### 群晖原生运行和源码交接

| 编号    | 核对项                   | 入口                                                              | 回归                                                                 | 升级后核对                                                                                                                                 |
| ------- | ------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| BO-C09a | 原生运行库               | [实现](../scripts/synology/native/native-service.py)              | [测试](../scripts/synology/native/native-service.test.py)            | 普通账号启动，核对 Node、Sharp、媒体工具、Python、字体、CMap、下载器、独立环境、运行库锁与媒体和下载配置。                                 |
| BO-C09b | 安装与生命周期           | [实现](../scripts/synology/native/initialize-service.py)          | [脚本](../scripts/synology/native/verify-native-lifecycle.py)        | 全新初始化、启动监督、延迟就绪、停止、升级、卸载分别检查。普通账号验证[升级中断重装](NATIVE_RECOVERY_3_13_0_R10115.md)，保留原配置及权限。 |
| BO-C09c | BookOrbit 标识与署名     | [实现](../client/src/lib/custom-distribution.ts)                  | [测试](../client/src/lib/custom-distribution.test.ts)                | 核对网页、向导、套件名和 Orbit 图标、包 ID `bookorbit-native`、上游署名与实际源码提交链接。                                                |
| BO-C10  | 原生 PostgreSQL 18       | [实现](../scripts/synology/native/prepare-native-pg-migration.py) | [测试](../scripts/synology/native/apply-native-pg-migration.test.py) | 检查连接池、非超级用户、扩展、旧库路径与账本、备份和隔离恢复。独立数据库套件另行维护。                                                     |
| BO-C43  | 迁移、升级凭证与异常重试 | [实现](../scripts/synology/native/schema-upgrade-policy.py)       | [测试](../scripts/synology/native/schema-upgrade-policy.test.py)     | 旧 SQL 与时间戳原样保留。核对允许起点、数据库进度、重本关联索引，验证缺凭证、程序已替换、重试与复查。                                      |
| BO-C44  | 定开源码与平台交接       | [实现](../scripts/synology/native/platform-build.py)              | [测试](../scripts/synology/native/platform-build.test.py)            | 区分官方标签、长期分支、定开标签和平台包号。复核工作流、锁文件、依赖、载荷契约和许可材料，安装与分发以平台证据为准。                       |

## 3.13 分版验收证据

此前交接 `synology-v3.13.0-r10108`，修复 DSM 升级失败后重试误判数据库已就绪的问题。脚本和隔离 PostgreSQL 18 回归已通过，正式 SPK 仍需平台验收。原 10107 实例已备份、补迁并恢复。见[故障与回归记录](NATIVE_UPGRADE_3_13_0_R10108.md)。

r10107 见[六阶段清单](CUSTOM_SIX_PHASES.md)与[验收记录](SIX_PHASES_3_13_0_R10107.md)。包含「我的追更」、音流进度同步、小说书源、书库体检与文件保护、作者系列订阅与日报、已读回顾和听读切换。已完成本地隔离验收。音流 Android 模拟器已验证直放、跨轨、暂停和重启续播，转码模式偶有进度未回传，真机待验。

使用说明见[追更和自动化](CUSTOM_READING_AUTOMATION.md)、[书源和书库](CUSTOM_SOURCE_AND_CARE.md)、[音流和阅读辅助](CUSTOM_AUDIO_READING.md)。

上次交接 `synology-v3.13.0-r10106` 时新增 `/api/v1/abs` 有声书兼容接口，复用 BookOrbit 的账号、授权与收听进度。已验证隔离环境的实际音频流和重新登录续播，当时尚未验证音流客户端和 DSM 部署。见[接入与验收记录](AUDIOBOOKSHELF_3_13_0_R10106.md)。

`synology-v3.13.0-r10105` 修复了追更排期和原书链接。自动追更在书源临时缺失状态或下载期间继续发章时保留排期。追更页显示上次检查和下次自动检查时间。搜索结果的书名可打开番茄、起点作品页或 GitHub 原文件。已完成隔离验收，平台构建、DSM 升级和生产追更待核验。见 [r10105 验收记录](FANQIE_FOLLOW_3_13_0_R10105.md)。

历史交接 `synology-v3.13.0-r10104`。番茄书源支持组合书名和原书编号查询，展示匹配名称、网页书名和按需加载的作品详情。自动追更兼容汉字间的间隔号计数差异，旧字数核对任务可由用户恢复。任务中心的类型筛选使用主题下拉框。平台构建、DSM 升级及生产追更待核验。 见[r10104 验收记录](FANQIE_FOLLOW_3_13_0_R10104.md)。

前次交接 `synology-v3.13.0-r10098`，修复番茄别名结果丢失和旧章改号导致追更暂停的问题，补充任务中断保护与恢复入口。源码已在隔离环境验收，群晖安装与原书追更结果待平台更新后确认。见[修复与验收记录](FANQIE_FOLLOW_3_13_0_R10098.md)。

长期分支 `bookorbit-custom` 当前源码基于 3.13.0。此前 `synology-v3.13.0-r10097` 已验证旧库迁移、书籍归并、权限、阅读记录、暂存区、追更状态、中文与下拉框交互。以下生产信息按各自记录日期保留。见[上次验收证据与限制](UPGRADE_V3_13_0_ACCEPTANCE.md)和[交接流程](SYNOLOGY_PLATFORM_BUILD.md)。

## 历史记录

下表保留 3.11 时的部署结论。合并范围以本文开头的逐项清单为准。

更新：2026-12-02。长期维护分支为 `bookorbit-custom`。生产基线为3.11.0-10095私用正式版，应用源码为`f2283c06`。本轮已完成目录防错部署、独立载荷构建及初始化验收；公开SPK仍未就绪。

详细需求见[需求记录](CUSTOMIZATION_REQUIREMENTS.md)，历史验证见[功能矩阵](CUSTOM_FEATURE_MATRIX.md)，代码落点见[补丁索引](CUSTOM_PATCH_INDEX.md)。

| 功能范围           | 已交付能力                                                     | 证据及边界                                                     |
| ------------------ | -------------------------------------------------------------- | -------------------------------------------------------------- |
| TXT导入与扫描      | 编码识别、章节读取、同书格式归属及重复扫描保护                 | 3.11保留；多编码与格式组合分别由自动化及样本实测覆盖           |
| TXT阅读与转换      | 网页阅读、目录与定位、转换EPUB、保留源文件及阅读记录           | 3.11隔离HTTP导入、转换、重启持久化通过                         |
| 中文元数据         | 豆瓣、百度、番茄、起点、七猫等提供商搜索、匹配、字段及封面策略 | 来源可用范围由各提供商实现决定，不承诺外部站点始终可用         |
| 元数据自动处理     | 队列、全局与书库覆盖、字段锁、并发与失败处理                   | 保留官方事务优化及定制来源分类追加标签                         |
| 封面与作者头像     | 占位封面补齐、持久封面、头像补充和刷新                         | 外部来源失败不等于正文下载成功或许可充分                       |
| 字体               | 中文字体导入、网页加载与持久化                                 | 原配置和字体文件在正式升级时比对保留                           |
| 小说检索           | 多来源聚合、部分关键词、别名与已入库提示                       | 元数据检索与正文获取分别验收                                   |
| 来源下载           | 番茄、起点公开章节、GitHub多仓库及通用规则来源                 | 仅使用来源正常可提供内容，不扩大为付费或受限内容支持           |
| 后台下载任务       | 持久队列、分页、进度、取消、恢复核对、批量重试                 | 下载完成、导入成功、待核对和失败状态分别记录                   |
| 删除范围           | 仅记录、仅文件、文件及记录；批量操作及确认弹窗                 | 文件范围包括已授权的缓存和入库文件，权限服务端检查             |
| 下载缓存与直链恢复 | 章节缓存复用、过期清理、HTTP版本校验和安全续传                 | 部分来源不具备断点条件时不伪造续传成功                         |
| 导入验重           | 来源、ISBN、哈希、书名作者、媒体与书库范围匹配                 | 新建、追加、替换显式选择；保留ID及记录                         |
| 共享评论           | 书评、回复、章节评论及段评的权限与分页                         | 客户端实现范围另行维护                                         |
| 跨格式阅读         | 网页书架进度、文件定位与阅读会话关联                           | 不混用音频时间和电子书位置                                     |
| 连载追更           | 稳定来源身份、别名核对、先检查新内容再获取并追加               | 3.11隔离更新流程通过；保留旧章、插图、元数据和定位             |
| 连载状态           | 来源与手动覆盖、互斥系统标签、完结补齐后停止                   | 自动与手动完结、连载、恢复来源状态回归通过                     |
| 连载展示           | 左上角连载/更新角标、阅读确认、独立追更页                      | 有来源才显示；完结且补齐末章后隐藏页签                         |
| EPUB目录           | 最多32级分组、展开收起、虚拟列表、预览和保存                   | 详情文件入口及工具集中入口；保存校验陈旧文件和写入权限         |
| 系列与不同版本     | 保留系列分卷；适配官方版本归组及独立追更                       | 合并、拆关联及退役文件需回归来源和阅读记录迁移                 |
| AI 提供商          | 新增 DeepSeek 预设，沿用 OpenAI Chat 配置流程                  | 预设、地址识别及请求端点已验证；真实密钥联调待做               |
| 中文界面           | 新增页面、状态、提示及客户端/服务端语言目录                    | 3.11新增338条；品牌与原始第三方正文不等同翻译键                |
| 原生SPK            | 普通账户生命周期、锁定运行库、数据库迁移及正常升级             | 当前自用生产版本已验证；通用全新安装另验                       |
| 官方3.11兼容       | 新卡片、只读书库、半星、系列单位、上传续传                     | 已有定制与官方功能联合验收，详见3.11记录                       |
| 书库目录纠正       | 56本EPUB迁至ebook，音频保留audiobook                           | 书目/文件ID、正文哈希、元数据与阅读记录核对通过                |
| 下载目录防错       | 多目录明确选择、保存folderId、后端归属与只读校验               | 3.11.0-10093已部署；多目录与跨库非法提交返回400                |
| GitHub版本管理     | 3.7至3.11定制Tag和源码Release、长期分支、完整提交保留          | 3.13 改为源码 Tag 交接，公开发布另验                           |
| 平台独立构建       | 固定Tag检出、统一入口、运行库锁、缓存校验和发布门槛            | 独立载荷重建已通过；完整公开SPK自动组包尚未就绪                |
| 通用安装与发行     | 显式端口/数据库/目录、随机密钥、原配置保留、向导               | 普通账户全新初始化5项、升级14项通过；DSM向导交互与公开材料待验 |

3.12 定制版源码已合入标准分支，适配与验证见[3.12 源码验收](UPGRADE_V3_12_0_ACCEPTANCE.md)。

3.11 期间曾使用独立书本图标，随后恢复 BookOrbit 名称与 Orbit 图标。见[标识恢复记录](BRANDING_RESTORE_20261202.md)。

## 3.11 验收与当时的待办

验收及部署结果见[本轮验收记录](PLATFORM_FIXES_ACCEPTANCE_20261201.md)。201张克隆表、31张业务表、8张配置表及16个配置文件核对通过。验收后明确设置本实例电子书默认目录为ebook、有声书为audiobook，该授权调整单独记录。未覆盖3.11.0-10091已有Tag。公开发行的组件许可、对应源码和构建材料目前仍有审计缺口，就绪标记保持false，不能只凭单元测试将其关闭。

Android 由独立仓库维护。[旧版待办](CUSTOMIZATION_REMAINING.md)仅供追溯，当前边界见本文开头和各版本验收报告。

## 2026-12-02 产品标识恢复

已按用户要求恢复BookOrbit名称和原始Orbit图标，网页、套件及安装向导同步恢复。正式版本3.11.0-10095，定制功能与数据保留，详见[验收记录](BRANDING_RESTORE_20261202.md)。
