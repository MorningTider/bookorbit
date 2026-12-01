# 群晖平台构建交付

更新：2026-12-01。此入口正在验收，不代表当前3.11.0-10093的源码Release已可公开分发SPK。正式发布条件以[开发与发布规范](CUSTOM_DEVELOPMENT_RELEASE_POLICY.md)及Release资产中的就绪标记为准。

## 平台接入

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

平台负责构建、包结构及分发校验；开发端仍负责功能、权限、业务回归、升级兼容和验收证据，不能由平台构建成功替代。
