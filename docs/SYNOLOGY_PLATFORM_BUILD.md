# 群晖平台构建交付

更新：2026-12-01。此入口正在验收，不代表当前3.11.0-10093的源码Release已可公开分发SPK。正式发布条件以[开发与发布规范](CUSTOM_DEVELOPMENT_RELEASE_POLICY.md)及Release资产中的就绪标记为准。

## 标准验收交接

1. 开发侧完成上游合并、定制功能回归与隔离数据库迁移验证，更新功能清单和验收记录，将验证过的代码合入并推送标准分支 `bookorbit-custom`。记录固定提交，平台无需合并代码。
2. 开发侧在固定提交上使用锁定的 Linux x86_64 原生构建入口生成应用载荷。使用 `platform-build.py` 的默认模式，传入候选清单、缓存目录和新的输出目录。8 GiB 是从零构建 Worker 的建议容量，低配置能否完成以实测为准。
3. 打包非 SPK 归档 `bookorbit-<应用版本>-linux-x86_64.tar.gz`。归档根下包含 `payload/`、`payload.inventory.json` 和 `platform-build.json`。载荷包含编译后的前后端、生产依赖、迁移脚本、锁定的原生运行库及构建来源记录。核对文件清单、目标架构和归档完整性，并生成 `SHA256SUMS`，覆盖归档和版本清单。
4. 在定制仓库创建**未发布的 GitHub Release 草稿**，目标固定到验收提交，标题和正文按 [Release 编写规范](CUSTOM_DEVELOPMENT_RELEASE_POLICY.md#github-release-编写规范)填写。附件包括应用归档、`synology-v<应用版本>-r<修订号>.json` 和 `SHA256SUMS`。Release 保留预定 tag 名，验收阶段无需单独推送 tag。核对远端附件状态和摘要，并把草稿 URL、附件名、完整提交及 SHA-256 交给平台。
5. 平台凭获准读取草稿的凭据手动取件，按清单校验归档、包 ID、版本、架构、源码提交和 SHA-256，再解包并使用已审批的打包配方组装验收 SPK。若 Worker 无草稿访问权限，使用平台可读的受控本地路径或私有制品存储。公开 Release 扫描仍跳过草稿。验收路径使用隔离环境。
6. DSM 安装向导、权限和生命周期脚本从固定提交的 `scripts/synology/native/spk/` 取得，分别位于 `WIZARD_UIFILES/install_uifile`、`conf/privilege` 与 `scripts/`。包 ID 为 `bookorbit-native`，独立依赖为 `postgresql18>=18.6-10020`。按验收结果单独决定正式发布及生产部署，公开就绪标记以实际证据为准。

## GitHub Actions 隔离验收 SPK

在 Actions 手动运行 **Synology SPK acceptance build**，选择 `bookorbit-custom`，填写已验收的完整提交 SHA、应用版本和套件修订号。工作流在 Linux x86_64 从源码编译前后端，组装锁定的原生运行库，验证普通用户生命周期，再生成 `bookorbit-native_x86_64_<版本>-<修订号>.spk`。同时校验包 ID、版本、PostgreSQL 依赖和 SHA-256。

私有仓库上传 SPK 与验收记录。在公开仓库，可传入接收方的 age 公钥 `archive_recipient` 以下载加密 SPK，接收方保管私钥并在解密后用 `SHA256SUMS` 校验。公开仓库省略公钥时只上传验收记录。如需由 Actions 直接交付，填写已存在的 `draft_release_id`。工作流在校验包之后复核草稿的 Tag 和源码提交，将 SPK 及同名 `.sha256` 附到该草稿。相同文件名已存在时拒绝覆盖，既有应用归档及其校验文件保持可用。工作流产物用于隔离验收，正式 Release 和生产部署按下方流程处理。

### 平台组包用应用归档

选择 `output_kind=application`，并填写固定源码提交、应用版本和修订号。工作流执行同样的 Linux 源码构建和普通用户生命周期验证，生成 `bookorbit-<应用版本>-<修订号>-linux-x86_64-actions.tar.gz`。归档根目录包含 `payload/`、`payload.inventory.json`、`platform-build.json`、`manifest.json` 和 `native-lifecycle.json`。平台校验归档及固定提交后，使用 `payload/` 与对应报告组装隔离验收 SPK。

填写 `draft_release_id` 可把此归档及同名 `.sha256` 上传至现有匹配草稿。正式发布门槛仍适用，平台需要获准读取草稿附件的凭据。选择 `output_kind=spk` 保留原验收包流程。

## 正式发布后的平台自动接入

统一配方为 `scripts/synology/native/platform-recipe.json`。仅处理指定仓库正式发布的GitHub Release，忽略draft、prerelease、历史归档和就绪标记为false的版本。普通push、Tag创建及上游发布不触发正式分发。

平台下载对应Release的JSON清单，校验包ID、版本与Tag，然后克隆Git仓库并检出该Tag。入口会核对HEAD与清单中的tagCommit一致、工作区没有受跟踪文件改动。GitHub自动生成的Source code压缩包缺少Git元数据，不能直接代替此步骤。

构建机需要Linux x86_64或支持linux/amd64的Docker BuildKit、Python3、Git和联网能力；建议至少8GiB内存，同一目标构建并发为1。构建不读取已部署容器、群晖配置、用户数据库或开发者的本地材料目录。

```sh
python3 scripts/synology/native/platform-build.py \
  --manifest /build/release.json \
  --cache /build/cache \
  --output /build/output
```

默认生成待验收载荷，不生成正式SPK。缓存目录可复用，输出目录必须不存在。Node、libatomic及辅助下载器按锁定HTTPS来源与SHA256获取；应用从当前提交构建；媒体/Python运行库从版本锁重建。Debian索引固定到2026-10-29官方快照，继续验证APT签名，只关闭历史索引的有效期检查；不会因当前镜像清理而自动改用新版本。

平台可以先用`--plan`只核对身份和门槛。`--public`还要求generalInstallationReady、publicSpkDistributionReady、automatedBuildRecipeReady全部为true。`--acceptance`必须与公开发布门槛一起使用，校验同一源码和载荷的验收材料。缺少完整公开发行证据时不能把私用SPK报告为公开就绪。

## 全新安装约定

安装向导采用DSM官方JSONP接口，收集应用端口、专用本机PostgreSQL连接、已授权书库根目录及首次设置令牌。数据库管理员须预先创建受限应用角色、独立空数据库，以及uuid-ossp、pg_trgm、unaccent、vector扩展。应用不使用数据库管理员身份，不修改其他套件数据库。

安装器校验目录权限、端口、受限角色和空数据库后执行迁移，配置及随机JWT密钥以0600写入套件私有状态目录。已有service.json时仅校验并保留，不用向导覆盖。迁移失败可用原参数恢复，预检失败或中断不会跳过空库检查。套件不创建或chmod用户书库。

## 当前未关闭的发布条件

- DSM全新安装向导的实际交互验收；普通账户全新初始化和正式升级已通过。
- 完整公开SPK的自动组包验收；锁定运行库及应用载荷独立重建已通过。
- 全部组件的许可文本、要求提供的对应源码和构建材料绑定；历史审计记录不能自动视为发行批准。
- 新修订以独立不可变源码Release交付，不覆盖3.11.0-10091，未就绪的公开发行门槛保持false。

开发侧负责验收应用载荷和业务回归。平台负责取件校验、SPK 组装及安装升级验收。正式发布后的独立构建仍按上面的自动接入条件执行。
