# 2026-12-01 电子书目录纠正

## 目录约定

- `/volume1/library/audiobook`：有声书与配套简介、演播说明、封面。
- `/volume1/library/ebook`：电子书。
- 仍使用原“听雨书斋”书库（libraryId=2），电子书目标 libraryFolderId=7。

## 执行与验证

生产版本 3.10.0-10089。通过现有 `/api/v1/books/move/preview` 和 `/api/v1/books/move` 接口执行，选择 `skip` 冲突策略，不重建书目、不重新导入、不合并记录。

共迁移 56 本 EPUB，成功 56，失败 0，跳过 0，合并 0。涉及书目编号：75、76、77、86、97 至 120、132 至 141、157、159 至 172、183、184、185。

迁移前在群晖保存 PostgreSQL 完整备份、逐文件 SHA-256、移动预览、相关数据快照。迁移后验证：

- 56 个书目编号、56 个文件编号保持不变。
- 所有文件均位于 ebook 根目录，原 EPUB 路径已不存在。
- 逐文件 SHA-256 相同，正文未修改。
- 元数据、封面关联、作者、标签、系列、阅读状态、阅读会话、追更、来源身份等关联表快照一致。
- 56 本详情、封面与文件 Range 阅读接口全部通过。
- 有声目录仍有 6651 个 M4A，电子书目录没有音频文件。迁移后 ebook 共 120 个 EPUB。
- audiobook 目录未发现残留 EPUB、PDF、MOBI、AZW3 或 FB2。

含 TXT 的 3 本有声书为《大奉打更人》《遮天》《我当阴阳先生的那几年（多人有声剧）》。TXT 文件名为 desc.txt、reader.txt、intro.txt，是音频配套文件，保留原目录。

## 备份与审计

群晖私有目录：`/volume1/homes/MorningTider/bookorbit-upgrade-v311-20261201/layout-migration/`。包含 `database-before.dump`、`before.json`、`preview.json`、`move-events.json`、`verification.json`，权限限制在管理账户。

后续 3.11 升级须重新采集迁移后的生产数据基线，不能使用迁移前的路径快照验收升级。

## 后续导入注意事项

当前按媒体类型的默认入库目录均未配置。现有书源页面仅传 libraryId，未传 folderId，服务端省略 folderId 时使用最小目录编号，可能再次落到 audiobook。后续适配必须显式传递电子书目录，或要求用户选择目录，不能通过重排目录编号、软链接或删除书目解决。此项与本次已完成的数据迁移分开记录，尚未部署修正。
