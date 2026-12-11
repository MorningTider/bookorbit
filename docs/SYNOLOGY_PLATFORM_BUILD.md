# 群晖平台构建交付

更新于 2026-12-11。

## 标准验收交接

1. 开发侧完成业务回归，合入并推送标准分支 `bookorbit-custom`，记录固定源码提交。GitHub 用于维护源码。
2. 开发侧在 Linux x86_64 或支持 linux/amd64 的 Docker BuildKit 构建机上运行 `platform-build.py`，生成 `payload/`、`payload.inventory.json` 和 `platform-build.json`。冷构建建议至少 8 GiB 内存。
3. 运行 `verify-native-lifecycle.py` 验证普通账户的服务生命周期。交付 gzip 应用归档、版本清单、生命周期报告和 SHA-256，核对归档、报告与源码提交一致。
4. 将应用归档上传至受控部署平台。交接记录包含固定提交、应用版本、套件修订号、目标架构、包 ID、文件大小、SHA-256 和已审批组包配方版本。
5. 平台流水线从上传归档取得应用载荷，校验摘要、版本、源码与载荷清单，按已审批配方和归档中的 DSM 文件组装 SPK，并验证包 ID `bookorbit-native` 和独立依赖 `postgresql18>=18.6-10020`。平台配方生成 INFO，绑定事先审查的向导、权限及生命周期脚本。
6. 平台将隔离组包产物和校验结果交回开发侧。开发侧负责准备完整正式 SPK，并按[正式 SPK 交付与原位升级](SYNOLOGY_DEPLOYMENT.md#正式-spk-交付与原位升级)验收最终成品。平台接收同摘要的正式 SPK 及验收记录，复核后发布。

上传后的自动触发和此项目的完整组包结果以平台实测为准。

```sh
python3 scripts/synology/native/platform-build.py \
  --manifest /build/version.json \
  --cache /build/cache \
  --output /build/output
```

在普通账户生命周期报告通过后，使用同一套载荷验证导出平台应用归档：

```sh
python3 scripts/synology/native/build-acceptance-spk.py \
  --application-archive --stage /build/output/payload \
  --lifecycle-report /build/native-lifecycle.json \
  --application-version 3.12.0 --revision 10098 --output /build/handoff
```

归档根目录包含 `sspks-application.json`、`payload/` 和 `dsm/`，交接目录附 `SHA256SUMS`。选择平台的「本地应用归档」来源，绑定已审批的组包配方及应用版本后上传并启动验收。

缓存目录可复用。输出目录须为新目录。构建使用锁定依赖和校验值。DSM 安装向导、权限与生命周期脚本位于同一源码提交的 `scripts/synology/native/spk/`。

## 全新安装约定

安装向导采用DSM官方JSONP接口，收集应用端口、专用本机PostgreSQL连接、已授权书库根目录及首次设置令牌。数据库管理员须预先创建受限应用角色、独立空数据库，以及uuid-ossp、pg_trgm、unaccent、vector扩展。应用不使用数据库管理员身份，不修改其他套件数据库。

安装器校验目录权限、端口、受限角色和空数据库后执行迁移，配置及随机JWT密钥以0600写入套件私有状态目录。已有service.json时仅校验并保留，不用向导覆盖。迁移失败可用原参数恢复，预检失败或中断不会跳过空库检查。套件不创建或chmod用户书库。

## 当前未关闭的发布条件

- DSM全新安装向导的实际交互验收；普通账户全新初始化和正式升级已通过。
- 完整公开SPK的自动组包验收；锁定运行库及应用载荷独立重建已通过。
- 全部组件的许可文本、要求提供的对应源码和构建材料绑定；历史审计记录不能自动视为发行批准。
- 新修订关联固定源码提交和独立平台记录，未达到的公开分发条件保持未就绪。
