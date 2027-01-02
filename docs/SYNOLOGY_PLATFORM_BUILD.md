# BookOrbit 群晖 SPK 构建与源码交接

自 3.13 起，开发侧交付验证通过的源码 Tag。群晖 SPK 部署发布一体化平台从定开仓库取源码，构建 Linux 应用并生成、校验和分发 SPK。开发侧无需手工构建应用归档、上传 SPK、创建 GitHub Release 草稿或发布 Release。

## 标准验收交接

1. 从 `bookorbit-custom` 开临时升级分支，合并官方正式版本标签，核对[定开清单](CUSTOM_FEATURE_STATUS.md)和上游改动。保留历史迁移，分别验证旧版升级、重复迁移及新库初始化。
2. 按[升级清单](UPGRADE_CHECKLIST.md)完成前后端、共享类型、Worker、权限、中文和业务回归。开发侧可以编译应用验证源码。记录测试环境、结果、未覆盖项和限制。阻塞问题未解决时不打交付标签。
3. 将通过验收的代码合入 `bookorbit-custom`，核对合入提交与测试内容一致，推送到 `origin`。核对远程已有标签和平台已用修订号，选取未使用的递增修订号。使用 `synology-v<应用版本>-r<修订号>`，与上游 `v3.x.y` 分开。
4. 在验证通过的确切提交上打标签并推送。确认远程标签解引用后的提交 SHA 与验收提交一致。发布后修正代码须再次验证并创建新标签，禁止移动或覆盖已交付标签。
5. 平台按配置监测标签或由操作员指定标签启动。核对运行记录中的仓库、标签、实际提交、配方修订和目标架构。源码交接、构建成功、DSM 升级验收及公开上架分别记录，不能仅凭标签推送判定上架或部署成功。

在确认工作区和提交后执行以下命令。先将 `VERSION`、`REVISION`、`VERIFIED_SHA` 设为本次应用版本、交付修订号和已验证的完整提交 SHA。

```sh
set -eu
git switch bookorbit-custom
test -z "$(git status --porcelain --untracked-files=no)"
test "$(git rev-parse HEAD)" = "${VERIFIED_SHA:?}"
tag="synology-v${VERSION:?}-r${REVISION:?}"
git tag -a "$tag" "$VERIFIED_SHA" -m "BookOrbit $VERSION r$REVISION"
python3 scripts/synology/native/platform-build.py --tag "$tag" --plan
git push --atomic origin HEAD:refs/heads/bookorbit-custom "refs/tags/$tag"
test "$(git ls-remote origin "refs/tags/$tag^{}" | cut -f1)" = "$VERIFIED_SHA"
```

## 平台流水线

| 配置项     | 约定                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 资源来源   | Git 源码仓库 `https://github.com/MorningTider/bookorbit.git`，不跟踪官方仓库或普通分支提交                                                                                             |
| 自动识别   | 选择「最新 Tag」，前缀 `synology-v`，按稳定版号和修订号选取，启用相应监测或调度后才会自动运行                                                                                          |
| 指定版本   | 选择「指定 Tag」并填写完整标签，适用于复验固定源码。该模式不会跟进下一标签                                                                                                             |
| 构建与测试 | 平台锁定提交，使用已审批配方、仓库的 Node 和 pnpm 版本及冻结锁文件，构建 Linux x86_64 应用。源码构建入口为 `scripts/synology/native/platform-build.py`，配方负责准备缓存与独立输出目录 |
| 生成 SPK   | 从同次构建取得应用文件和 DSM 脚本，使用包 ID `bookorbit-native`、架构 `x86_64`、独立依赖 `postgresql18>=18.6-10020`。版本取自定开 Tag，启用平台递增时以实际分配的修订号为准            |
| 校验与发布 | 平台检查 INFO、脚本权限、摘要、升级兼容性和安装结果，按项目审批及分发策略上架。保存源码 SHA、构建记录、SPK SHA-256 和恢复依据                                                          |

### 平台取源和核验

平台使用 Git 检出，保留 `.git` 和所选 `refs/tags/…`。只有源码压缩包或只拉取分支的浅克隆无法核对标签。仓库提供[参考配方](../scripts/synology/native/platform-recipe.json)，平台项目仍需绑定实际执行器、构建配方和组包步骤。平台记录中的源码 SHA 须与标签解引用后的 SHA 相同。

```sh
git fetch origin "refs/tags/$tag:refs/tags/$tag"
git switch --detach "refs/tags/$tag"
test "$(git rev-parse HEAD)" = "$(git rev-parse "refs/tags/$tag^{commit}")"
python3 scripts/synology/native/platform-build.py --tag "$tag" --plan
```

`--plan` 只检查标签、提交、工作区与版本对应关系。平台在独立工作区用 `--cache` 和 `--output` 替换 `--plan` 构建应用。该入口的 `payload` 交给平台组装 SPK，不能把应用构建成功计为安装通过。平台应拒绝历史归档回流、重复修订和不符合标签格式的输入。若使用仓库中保留的公开分发入口，需另行提供审批清单及与提交、产物匹配的验收证据。单独传入 `--tag` 无法启用 `--public`。

若平台没有取到预期版本，先检查标签前缀、监测模式、调度、凭据和配方绑定。构建失败可针对同一提交复查日志，源码修复重新走验收和新标签流程。历史「本地应用归档」和「成品 SPK」是其他平台输入方式，均不属于当前 BookOrbit 标准交接。

平台的安装及原位升级检查见[部署文档](SYNOLOGY_DEPLOYMENT.md#正式-spk-交付与原位升级)。以下约定保留给平台维护者。

## 原位升级的发布检查

以普通套件账号验证最终包的 `preinst`、`postinst` 与 `preupgrade`、`postupgrade`，同时检查平台包装前后的脚本。保持 PostgreSQL 套件私有目录对 BookOrbit 不可读。演练旧程序已删除、新程序尚未装入时从「安装」入口恢复，保留原存储空间的私有状态。正常升级由 `postupgrade` 迁移，中断后重装由 `postinst` 核对原库。r10115 须覆盖 10113 的 164 条迁移起点，仅验证 10114 的 165 条无法覆盖这次恢复。详见[中断恢复交接](NATIVE_RECOVERY_3_13_0_R10115.md)。

自 r10108 起，平台须对每个承诺支持的升级起点核验实际交付物。先校验包身份和来源，在隔离目录安全解出旧 SPK 和候选 SPK 的应用根目录。两个目录都应直接包含 `acceptance-build.json` 和 `app/migrations/`。从候选标签的可信源码检出执行以下命令，不能把同一个目录同时当作两个版本。

```sh
python3 -B scripts/synology/native/schema-upgrade-policy.py \
  --previous-root "$PREVIOUS_APPLICATION" --root "$CANDIDATE_APPLICATION"
```

1. 平台从旧实包读取迁移目录摘要及 `app/migrations/meta/_journal.json` 的条数，逐项比较 SQL 与时间戳。旧记录必须是候选记录的完整前缀。覆盖所有仍可直接升级的版本，包括中间版本未安装的情况。
2. 迁移目录变化时，平台须用隔离 PostgreSQL 18 验证旧库升级、实际 HTTP 导入及旧数据读取，再生成该载荷的 `schema-upgrade-acceptance.json`。文件位于候选应用根目录，其 SHA-256 写入 `acceptance-build.json` 的 `schemaUpgradeAcceptanceSha256`。缺件、摘要不符、漏验起点或失败都阻止发布。
3. 凭证沿用 `kind=native-schema-upgrade-acceptance`、`passed=true`、`postgresMajor=18` 和 `sourceCommit`、`applicationMigrationSha256`、`payloadInventorySha256`。四项检查 `appendOnlySql`、`isolatedPg18Migration`、`isolatedHttpImports`、`previousSchemaReviewed` 均须有实测依据。`previousMigrationCounts` 是以已验收旧包迁移摘要为键、实测记录条数为值的对象，其键与 `allowedPreviousMigrationSha256` 完全一致。不要硬编码条数或复用其他构建的凭证。
4. 对最终封装的包重新运行上述离线检查。退出码为 0 且 `packageCheckPassed=true` 才通过这一项。其 `databaseChecked=false`，仍须验证 DSM 的首次升级、替换程序后中断再试、重复执行和备份恢复。升级使用套件专用账号。每次检查本轮退出码及新生成的 `schema-upgrade-result.json`，要求 `databaseChecked=true`、`verifiedMigrations` 等于目标记录数，提交和迁移摘要与候选包一致。确认 DSM 状态、应用健康和旧数据可用后才能放行。

如发现程序已更新而数据库仍在旧版，保留两个版本的包、日志和私有状态。先备份数据库、配置和应用数据并验证可恢复性。核实旧库起点，使用经该起点验收的修复包。勿修改迁移记录、伪造凭证或直接删除私有目录。详见 [10107 故障与回归记录](NATIVE_UPGRADE_3_13_0_R10108.md)。

## 全新安装约定

安装向导采用DSM官方JSONP接口，收集应用端口、专用本机PostgreSQL连接、已授权书库根目录及首次设置令牌。数据库管理员须预先创建受限应用角色、独立空数据库，以及uuid-ossp、pg_trgm、unaccent、vector扩展。应用不使用数据库管理员身份，不修改其他套件数据库。

安装器校验目录权限、端口、受限角色和空数据库后执行迁移，配置及随机JWT密钥以0600写入套件私有状态目录。已有service.json时仅校验并保留，不用向导覆盖。迁移失败可用原参数恢复，预检失败或中断不会跳过空库检查。套件不创建或chmod用户书库。

## 历史验收与公开分发条件

以下是之前版本的状态。3.13 的平台构建、DSM 安装和上架结果须单独记录。

- DSM全新安装向导的实际交互验收；普通账户全新初始化和正式升级已通过。
- 完整公开SPK的自动组包验收；锁定运行库及应用载荷独立重建已通过。
- 全部组件的许可文本、要求提供的对应源码和构建材料绑定；历史审计记录不能自动视为发行批准。
- 新修订关联固定源码提交和独立平台记录，未达到的公开分发条件保持未就绪。
