# BookOrbit 上游升级检查清单

每次把官方新 tag 合入定制分支时使用。完成状态要附命令、测试结果或部署日志，不能只勾选而没有证据。

先阅读[定制仓库开发与发布规范](CUSTOM_DEVELOPMENT_RELEASE_POLICY.md)，开发侧完成官方功能和既有定制功能的业务验证；平台负责后续构建分发，不替代本清单中的验收。

## 发布与分支收尾

- [ ] 核对官方新增及变更功能、既有定制功能的逐项结果，记录跳过原因、未验证范围和已知问题。
- [ ] 确认临时分支的全部代码及发布后记录已保留到 `bookorbit-custom`，再按远程预期 SHA 清理分支。
- [ ] 确认最终提交通过源码、业务及隔离数据库升级验证，推送 `bookorbit-custom` 和新的定开 Tag，核对标签解引用后的远程 SHA。
- [ ] 按[源码交接流程](SYNOLOGY_PLATFORM_BUILD.md#标准验收交接)记录定开 Tag 和验证结果。平台另存配方版本、SPK 摘要和隔离验收结果。

- [ ] 检查已知限制、依赖、数据库恢复要求及敏感信息；按平台规则保留历史验收记录。

## 生成本次核对表

合并前先读[当前定开清单](CUSTOM_FEATURE_STATUS.md#按功能核对)和[补丁索引](CUSTOM_PATCH_INDEX.md)。从仓库根目录执行以下命令，将输出放入本次升级报告。每一行单独填写，按[功能矩阵](CUSTOM_FEATURE_MATRIX.md)记录证据。目标版本适配中新加的行也要补进报告。

```sh
awk -F ' *[|] *' '
  BEGIN {
    print "| 编号 | 核对项 | 合并决定及理由 | 验证结果 | 证据与限制 |"
    print "| --- | --- | --- | --- | --- |"
  }
  $2 ~ /^BO-C[0-9]+[a-z]?$/ {
    if (seen[$2]++ || !$3 || !$4 || !$5 || !$6) { print "Invalid row " NR > "/dev/stderr"; exit 1 }
    print "| " $2 " | " $3 " | 待评估 | 未验证 | 待补 |"
    n++
  }
  END { if (!n) exit 1 }
' docs/CUSTOM_FEATURE_STATUS.md
```

## 找出双方改过的文件

在合并前设置 `BASE_TAG` 为当前定开已合入的官方标签，`TARGET_TAG` 为已核实的目标官方标签。`CUSTOM_REF` 默认取本地长期分支，先确认已同步；复盘时可指定合并前的提交或定开标签。如复盘 3.12 到 3.13，使用 `BASE_TAG=v3.12.0`、`TARGET_TAG=v3.13.0`、`CUSTOM_REF=3ad3ebbccc3f695afd4ff35204134595f5c1ae89`。在 Bash 或 Zsh 执行，命令只读取 Git 并写入新临时目录。

```bash
(
  set -euo pipefail
  export LC_ALL=C
  base=$(git rev-parse --verify "refs/tags/${BASE_TAG:?}^{commit}")
  target=$(git rev-parse --verify "refs/tags/${TARGET_TAG:?}^{commit}")
  custom=$(git rev-parse --verify "${CUSTOM_REF:-refs/heads/bookorbit-custom}^{commit}")
  git merge-base --is-ancestor "$base" "$custom"
  git merge-base --is-ancestor "$base" "$target"
  out=$(mktemp -d)
  printf 'base=%s\ntarget=%s\ncustom=%s\n' "$base" "$target" "$custom" > "$out/refs.txt"
  git diff --no-renames --name-only "$base" "$custom" | sort -u > "$out/custom.txt"
  git diff --no-renames --name-only "$base" "$target" | sort -u > "$out/upstream.txt"
  comm -12 "$out/custom.txt" "$out/upstream.txt" > "$out/shared.txt"
  printf '%s\n' "$out"
  wc -l "$out"/*.txt
)
```

按上述 3.12 到 3.13 的历史提交演练，定开侧 903 个路径、上游侧 1,470 个路径，其中 139 个双方都改过。交集包含自动合并的文件，不能当作 Git 冲突数。新版本应重新计算。

- [ ] 把 `refs.txt` 中三个 SHA 写入报告。先审 `shared.txt`，再按 `custom.txt` 查删改、改名、定开独有文件及接入点。检查 `upstream.txt` 中官方新增、移除和行为变化，尤其是新文件接替旧入口的情况。
- [ ] 合并后用 `git diff --name-status "$TARGET_TAG" HEAD` 对照合并前的定开差异。即使 Git 自动合并成功，也要逐项确认上游接管、保留、改造或退役的依据，不能用交集代替全表。
- [ ] 逐项回看[待验证场景](CUSTOM_FEATURE_MATRIX.md#待验证场景)和上次验收的跳过项。独立客户端和 PostgreSQL 套件分别验收，服务端只记录已验证的兼容范围。

## BO-C11 连载追更

- [ ] 核对[连载追更维护记录](SERIALIZED_BOOK_FOLLOW.md)，运行状态策略、来源目录、EPUB、API 权限及持久队列测试。
- [ ] 按[当前追更行为](CUSTOM_READING_AUTOMATION.md)验证周期、下载入库后可选启用、手动检查不顺延、执行前重新检查权限、首个新增章节和通知。为 `book-follow.repository.test.ts` 配置独立的 `BOOK_FOLLOW_TEST_DATABASE_URL`，检查输出中是否有跳过。
- [ ] 验证已完结与未知默认不调度，最后章节同步完成后才结束原有订阅，手动覆盖优先。
- [ ] 验证明确完结才添加标签，来源未知不撤销标签，用户手动标签及元数据锁保持。
- [ ] 复验原章节字节、路径与定位、书目及文件 ID、元数据、阅读记录、备份和失败回滚。
- [ ] 核对任务中心注册、分页计数、取消与文件提交互斥、重启后待确认、中英文和移动端界面。
- [ ] 检查下载器互斥、自动检查批次上限及按用户和书籍去重。
- [ ] 原生 SPK 交付前核对 Drizzle 迁移及 PG18 隔离验收，不沿用旧迁移指纹报告。

## 上游版本与工作区

- [ ] 从官方仓库确认新正式 tag、提交哈希和发布日期。
- [ ] `git fetch upstream --tags` 后确认 tag 指向与官方发布一致。
- [ ] 确认当前工作区干净，定制分支和升级分支名称正确。
- [ ] 创建升级分支，只合并正式 tag，不混入上游未发布分支提交。
- [ ] 检查合并提交和冲突，记录每个定制补丁是否仍然需要。
- [ ] 更新 `CUSTOM_BRANCH_WORKFLOW.md`、需求清单和功能矩阵中的基线版本。

## 源码和依赖

- [ ] 检查 `AGENTS.md`、README、开发文档、迁移指南及上游 breaking changes。
- [ ] 按该 tag 要求安装准确 Node、pnpm 版本和依赖，确认使用锁文件的 frozen install。
- [ ] 构建 `packages/types`、`packages/plugin-api` 和所有共享包，再执行全量类型检查。
- [ ] 检查 TXT 上传、扫描、元数据提取、转换、TXT/EPUB 归并和格式选择 API。
- [ ] 检查豆瓣、番茄和后续中文提供商接口变化、字段权限、封面 URL、超时和限流处理。
- [ ] 检查自动刮削队列的并发上限、进度、失败日志、重试和幂等行为。
- [ ] 检查插件 API、插件装载位置、插件配置、来源合法性和下载后入库流程。
- [ ] 检查新增或修改的中英文 locale、格式校验、权限检查和多用户隔离。
- [ ] 确认 `node_modules`、`.pnpm-store`、构建产物、`.env` 和本地测试数据没有进入提交。

## 数据库和验证

- [ ] 从上次定开交接标签提取 [Drizzle 账本](../server/src/db/migrations/meta/_journal.json)，逐项比较完整前缀、SQL 摘要与时间戳。官方和定开从 0125 起存在差异，不能按相同文件编号覆盖。核对 [migrate.ts](../server/src/scripts/migrate.ts) 的旧播客数据检查。
- [ ] 按[原位升级回归](NATIVE_UPGRADE_3_13_0_R10108.md)验证空库、正常旧库、缺少凭证、旧历史被改写、程序已替换但数据库落后、重复执行及恢复。[r10109 的隔离样本](DATA_PROTECTION_3_13_0_R10109.md)分别从 157、161 条升级到 162 条，末条为 `0189`。每次依据候选版本和真实旧库重新核对。
- [ ] 跨库移动、扫描认领、显式合并分别测试。重本没有进度、只有一类关联时，检查评论与回复、导入身份、任务、上传会话、版本组、历史合并记录和阅读偏好。替换操作须指向保留的文件并继续校验原摘要。
- [ ] 用同库同名且可见性不同的作品验证番茄旧书名提示。核对过滤发生在结果限量和请求书源之前。群晖原生进程另验[媒体及下载参数](CUSTOM_AUDIO_READING.md#群晖原生套件配置)的缺省、显式和非法值。

- [ ] 对照上游数据库 schema 变更；按项目 Drizzle 流程生成迁移，不手写 SQL。
- [ ] 在临时数据库运行迁移、回滚演练和目标版本测试。
- [ ] 运行相关单元测试、前后端类型检查、lint、格式检查和生产构建。
- [ ] 测试大书库分页、批处理和扫描性能，确认无全库载入、无 N+1 查询、并发有界。
- [ ] 端到端验证 TXT 上传、扫描、手动转换、格式共享元数据和 EPUB 客户端读取。
- [ ] 端到端验证自动元数据获取、失败重试、封面显示和有声书/M4A 入库。
- [ ] 书源检索和下载只对已确认合法的来源测试，并分别记录搜索、实际文件获取和入库结果。
- [ ] 在隔离数据库中验证旧版升级、重复迁移、数据保留和应用启动。

## 平台侧的镜像、SPK 和群晖验收

以下项目在源码 Tag 交接之后执行。开发侧不制作 SPK。

- [ ] 构建并固定版本号的 BookOrbit 镜像或 SPK，记录摘要、依赖版本和构建来源。
- [ ] 如果使用 SPK，检查包结构、脚本权限、架构、DSM 兼容性及停止/启动/升级/卸载行为。
- [ ] 检查 Docker Compose 的 `APP_IMAGE`、端口、时区、持久化目录和书库挂载。
- [ ] 确认 PostgreSQL 主版本和 pgvector 版本；未经验证不从 PostgreSQL 18 切换到 17 或反向复用数据目录。
- [ ] 按本次用户授权确认数据保护方式。明确要求不创建备份时遵从该要求，先完成隔离迁移验证并记录生产只读摘要。
- [ ] 用独立端口、数据库、应用数据目录和测试书库完成隔离安装。
- [ ] 查看应用和数据库日志，确认健康检查正常且没有静默启动失败。
- [ ] 完成验收后再切换生产服务，并记录切换时间和回滚镜像/SPK。
- [ ] 发生失败时恢复旧版本和匹配的数据备份，记录问题后停止生产切换。

## 收尾记录

- [ ] 更新 `CUSTOMIZATION_REQUIREMENTS.md` 的实现状态和未完成项。
- [ ] 更新 `CUSTOM_FEATURE_MATRIX.md`，只把实际验证通过的功能标记为完成。
- [ ] 更新群晖部署文档中的已验证镜像、数据库、目录、端口和日志位置，不写密码或令牌。
- [ ] 保存测试输出、构建摘要和隔离环境验收结果，排除用户文件、凭据和隐私数据。

## 中文书源后台任务

- 确认迁移包含 `book_source_jobs` 及其用户历史、活动队列和来源去重索引。与上游合并时检查 Drizzle 迁移序号和 snapshot 分支冲突，不可仅按文件名覆盖上游迁移。
- 测试提交后关闭页面，再次打开可见任务；检查取消、重试、权限撤销以及同书重复提交。
- 强制中断下载实例，确认子进程退出，过期租约能被处理；入库未确认的任务不能自动重下。
- 固定番茄运行材料版本与 SHA-256；变更上游下载器时重新执行实际 EPUB、章节完整性、成功/取消/超时及父进程退出测试。
- 使用独立 PostgreSQL 测试库执行后台任务集成测试，不在生产数据库运行会重建表的测试。
- 执行 `pnpm --filter client validate:locales`，并检查新增英文键是否同步补齐简体中文。该校验允许其他语言目录稀疏，不能代替简体中文完整性检查。

## 下载故障恢复专项

- 使用`scripts/book-source/verify-direct-recovery.mjs`运行实际编译下载器，而非仅mock fetch。脚本仅使用新建临时目录、2MiB合成载荷和回环测试代理，不写书库或数据库。指定`BOOK_SOURCE_APP_ROOT`为编译服务端package.json路径，Node24或目标NAS运行时执行。
- 覆盖socket中断重试、确认部分文件落盘后SIGKILL并启动新进程续传、响应ETag变更、错误Content-Range与无校验器部分文件拒绝恢复。成功后校验SHA256，失败后有界等待异步清理。测试源在部分传输时主动停住，不能依靠固定毫秒延迟恰好杀在传输中间。
- `scripts/book-source/verify-nas-job-recovery.mjs`只允许`BOOKORBIT_VERIFY_ISOLATED=1`及隔离数据库URL。它创建随机`bookorbit_recovery_verify_*`临时库，执行原0125/0126迁移，并在finally删除临时库。迁移文本JSON由仓库迁移文件生成，传入容器`/tmp/bookorbit-job-recovery-migrations.json`，不得改用生产数据库执行。
- 区分两种恢复：直链文件有安全HTTP校验器时可续传；章节后台任务下载中断标记失败后由用户重试。入库阶段中断不可自动重下，必须先核对书库，旧worker不得覆盖新状态。
- 对206/416续传响应，如果源站明确返回不同ETag或Last-Modified，拒绝拼接，关闭响应并清理暂存；不能只验证字节起点和总长度。

## 3.8定制升级

- 对照UPGRADE_V3_8_0_ACCEPTANCE.md逐项核对，避免只检查合并冲突文件。
- API密钥范围使用完整LibraryScopeSubject传入权限校验，检查自定义路由的读写和跨库限制。
- 已执行迁移保留原文和SHA256，Drizzle生成追加结构迁移，核对与官方新增语句一致，再运行PG18隔离迁移。
- 扫描并发改动需同时验证TXT转换附件归属、自写入保护和重复扫描。
- 新增翻译同步简体中文，原生运行时服务端语言目录及serverText收据继续核对。

## 3.10 后续升级专项

- 保留独立版本与系列分卷语义，验证不同版本归组不改变来源编号、正文、阅读进度及追更设置。
- 检查 BookConsolidationRepository 的追更迁移、活动任务及双方订阅冲突保护，以及重复文件退役时来源状态和已读版本迁移。
- 运行 book-follow-consolidation.test.ts 及合并外键注册表测试，新书籍/文件外键不得静默遗漏。
- 将迁移保留范围延伸到本次合并前定开账本的最后一条。按上面的数据库检查执行，重复迁移不得增加账本记录。
- 正式追更配置以当次生产快照为准，不把历史记录中的自动开关状态硬编码到验收。
- 新增键同步简体中文并保留 ICU 参数，核对版本名称和首次出版年份。
