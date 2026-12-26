# BookOrbit 3.13.0 r10110 番茄多卷书回归

基于官方 `v3.13.0` 和定开 `synology-v3.13.0-r10109`，业务改动见 [d299c622](https://github.com/MorningTider/bookorbit/commit/d299c622245403feb01052337825ccba79fa8d5a)。未合并新的上游版本。交接标签为 `synology-v3.13.0-r10110`。

## 复现与定位

[番茄原书目录](https://fanqienovel.com/page/7166580408522378292)共 8 卷，依次有 157、64、110、77、43、149、2、2,366 章。只读检查失败任务暂存的 EPUB。阅读顺序有 2,978 个不同条目，其中简介和目录各 1 页，8 页卷首页，2,968 个连续编号的章节文件。分卷起点与公开目录一致。

[下载器 v2.4.15](https://github.com/zhongbai2333/Tomato-Novel-Downloader/blob/v2.4.15/src/book_parser/finalize_epub.rs#L800-L819)把卷名写进标题和一个不缩进的段落。旧校验去掉标题后把重复的卷名当作正文，数成 2,976 章。仅检查原文件结构，没有下载、复制正文或重新入库。

## 实现和测试

- BO-C27 入库与 BO-C29 追更共用卷页识别。除原有纯标题页外，识别下载器生成的五位编号辅助页，要求页面标题、一级标题与唯一的 `p.no-indent` 卷名一致。额外正文、插图、普通章节文件均不按该格式排除。继续检查真实缺章、空章、重复正文和引用。
- BO-C29 对下载器的 `table-of-contents.html` 逐卷核对链接、标题和原起点，仅允许延长末卷或按新卷页位置追加分组。旧章节、旧链接及原有标题不改写。另验 EPUB 导航和 NCX。
- macOS、Node 24.22.0、pnpm 12.29.0、PostgreSQL 18.4。用上述分卷章数生成临时 EPUB，按顺序写入 8 个同名标题与段落的扉页、2,968 个不同的合成正文页及简介和目录。旧构建复现 2,976 章并且无法建立追更映射。新构建对同一文件通过 `assertSourceEpub`，用 `establishFollowBaseline` 逐项比对 2,968 个章节编号、标题和路径，全部一致。
- 在 `server` 运行 `pnpm exec vitest run src/modules/book-source/ src/modules/library-care/`，35 个文件 335 项通过。使用专用临时库，覆盖额外正文、含图卷页、同卷号、跨卷追加、老章改名、卷名不符和错位链接。另运行 `pnpm exec vitest run --config vitest.config.e2e.ts --testTimeout=45000 --hookTimeout=60000 test/book-follow.e2e-spec.ts test/source-discovery.e2e-spec.ts`，3 项通过，含两个读者、定时追加、完结停更与权限检查。外部书源使用测试替身。
- `pnpm run build:server`、服务端 Prettier、ESLint 和根目录 `pnpm run verify:fast` 通过。与 r10109 比对数据库结构、迁移目录、迁移入口和群晖脚本，均无变化。隔离库初始化、重复迁移与完整备份恢复均保留 162 条迁移。接口测试后再次备份并恢复到独立库，两个库重跑迁移前后的数据导出摘要一致。

## 验收边界

未改动客户端和接口，未执行全仓业务测试。已完结的样本不用于真实跨卷追更。未构建 SPK，未在 DSM 部署、重跑原任务或验证入库后的阅读进度。平台按[源码交接流程](SYNOLOGY_PLATFORM_BUILD.md#标准验收交接)构建并独立验证候选包。验收时核对任务只入库一次、卷标题可见、首末章和跨卷跳转正确。

## 平台版本说明

BookOrbit 3.13 群晖适配版基于 [BookOrbit](https://github.com/bookorbit/bookorbit)，适用于群晖 DSM 的 Linux x86_64 套件。本项目以非商业目的维护和发布。

### 问题修复

- 番茄多卷书下载后，重复展示卷名的卷首页不再被误算为正文。因这个问题入库失败的书，升级后可在「后台下载任务」重试原任务。
- 追更可在多卷内嵌目录的最后一卷续写，并按已核对的卷首页增加新卷。

### 升级须知

书源如果在旧章节前补插卷页、移动旧章或修改目录归属，追更仍会停止并提示核对，以保护本地正文和阅读位置。
