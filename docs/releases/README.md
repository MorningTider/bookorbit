# 群晖定制源码版本发布记录

## 定开源码 Tag

- [3.13.0 r10115](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10115) 修复 PostgreSQL 私有目录引起的预安装失败，新增中断后重装恢复入口，见[恢复说明和验收](../NATIVE_RECOVERY_3_13_0_R10115.md)。

- [3.13.0 r10114](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10114) 取消书籍上传、书源下载和导出的固定大小上限，见[大文件验收与升级说明](../LARGE_BOOKS_3_13_0_R10114.md)。
- [3.13.0 r10113](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10113) 修复待开启追更、共享文件核对、备份和恢复提醒，见[五阶段验收与升级说明](../FOLLOW_RELIABILITY_3_13_0_R10113.md)。
- [3.13.0 r10112](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10112) 修复自动追更成功后仍显示旧失败的问题，见[追更回归记录](../FOLLOW_RECOVERY_3_13_0_R10112.md)。
- [3.13.0 r10110](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10110) 修复番茄多卷书的章数误判和分卷内嵌目录追加，见[实书核对、回归和升级说明](../FANQIE_VOLUMES_3_13_0_R10110.md)。
- [3.13.0 r10109](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10109) 修复重本关联保留、番茄旧书名提示权限和群晖原生参数传递。涉及新增索引，见[升级验收与平台说明](../DATA_PROTECTION_3_13_0_R10109.md)。
- [3.13.0 r10108](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10108) 修复群晖原位升级和重试时误判迁移完成，见[故障与验收记录](../NATIVE_UPGRADE_3_13_0_R10108.md)。
- [3.13.0 r10107](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10107) 追更管理、音流联调、书源、书库体检和恢复、订阅日报、阅读辅助与听读切换，见[验收记录与平台说明](../SIX_PHASES_3_13_0_R10107.md)。
- [3.13.0 r10106](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10106) 新增供音流接入的 Audiobookshelf 兼容接口，见[接入与验收记录](../AUDIOBOOKSHELF_3_13_0_R10106.md)。
- [3.13.0 r10105](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10105) 修复自动追更排期、末章补齐与共享文件误报，搜索结果可直达原书，见[验收记录与平台说明](../FANQIE_FOLLOW_3_13_0_R10105.md)。
- [3.13.0 r10104](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10104) 更新番茄搜索卡片、追更字数核对和任务类型筛选，见[验收记录与平台说明](../FANQIE_FOLLOW_3_13_0_R10104.md)。
- [3.13.0 r10098](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10098) 修复番茄别名搜索与追更旧章改号，见[验收记录与平台说明](../FANQIE_FOLLOW_3_13_0_R10098.md)。
- [3.13.0 r10097](https://github.com/MorningTider/bookorbit/tree/synology-v3.13.0-r10097) 对应[源码验收](../UPGRADE_V3_13_0_ACCEPTANCE.md)，平台按 Tag 取源，应用构建、SPK 安装及发布状态以平台记录为准。
- [3.12.0 r10096](https://github.com/MorningTider/bookorbit/tree/synology-v3.12.0-r10096) 见[上次验收](../UPGRADE_V3_12_0_ACCEPTANCE.md)。

## 历史 Release

3.13 起通过[定开源码 Tag](../SYNOLOGY_PLATFORM_BUILD.md)交接，由平台按 Tag 构建并校验 SPK。以下历史 Release 用于标记已验收的定制代码版本，独立于官方v3.x Tag。正式Release不自动表示通用SPK已可公开分发，平台需读取附带清单中的就绪标记。

| 版本         | GitHub Release                                                                                            | 状态                                    |
| ------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 3.7.0-10044  | [synology-v3.7.0-r10044](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.7.0-r10044)   | 历史归档                                |
| 3.8.0-10059  | [synology-v3.8.0-r10059](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.8.0-r10059)   | 历史归档                                |
| 3.9.0-10085  | [synology-v3.9.0-r10085](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.9.0-r10085)   | 历史归档                                |
| 3.10.0-10089 | [synology-v3.10.0-r10089](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.10.0-r10089) | 历史归档                                |
| 3.11.0-10091 | [synology-v3.11.0-r10091](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.11.0-r10091) | 已部署历史修订                          |
| 3.11.0-10093 | [synology-v3.11.0-r10093](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.11.0-r10093) | 目录防错历史修订                        |
| 3.11.0-10095 | [synology-v3.11.0-r10095](https://github.com/MorningTider/bookorbit/releases/tag/synology-v3.11.0-r10095) | 当前已测试并部署版本，恢复BookOrbit标识 |

历史Tag固定在实际打包提交，应用构建源码单列记录；不重写官方Tag，不同版重建不得覆盖同版产物。现有SPK不作为本次公开Release附件。

## 分支清理

以下远程分支没有独有提交，全部内容已包含于长期分支codex/bookorbit-custom。先保留全部提交及版本Tag，再按预期SHA原子删除旧分支。

| 分支                    | 清理前SHA                                  |
| ----------------------- | ------------------------------------------ |
| codex/upgrade-v3.10.0   | `c26489cce94e37d035490ee6a1b816a5168156d4` |
| custom/bookorbit-v3.8.0 | `26006e975b42666dae48fc90777aeaf9ad4be553` |
| upgrade/upstream-v3.7.0 | `e25ebb5f43535832db664b1e7fc39dc4869c163a` |
| upgrade/upstream-v3.8.0 | `e33a8f14299a2e2c5c59b4b098d22cc9e385b31a` |

main、dependabot、generated-charts、l10n_main含未进入最新定制分支的独有提交，保留，不强行合并或删除。当前长期定制开发分支为 `bookorbit-custom`。

## 长期分支整理

2026-12-01，将原codex/upgrade-v3.11.0的全部历史保留在codex/bookorbit-custom，包括Release Tag之后的部署验收记录和发布清单。旧分支删除前的SHA为 `b2aa6634c8545dc73665efd9f17f4b5b9589cb40`，它必须是长期分支的祖先；远程创建长期分支和删除旧分支采用同一次带预期SHA保护的原子推送。所有发布Tag和Release保持不变。
