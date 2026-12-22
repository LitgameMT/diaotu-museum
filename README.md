# 弔图博物馆

> 昔人修史于竹帛，今人留影于梗图。编纂新世代的互联网记忆。

- 线上地址：<https://litgamemt.github.io/diaotu-museum/>
- 关联博客：<https://litgamemt.github.io/>
- 馆长 / 维护者：**白玖**

## 架构说明（方案 C）

- **主仓库 `diaotu-museum`**：纯静态前端代码 + `public/data/` 下的编目 JSON（按月拆片，永远轻盈几 MB）。
- **按年拆分图库仓库**：`diaotu-assets-2022`、`diaotu-assets-2024`、`diaotu-assets-2025`…（静态图转双尺寸 WebP，保留动图原动画；跳过 `.mp4` 视频）。
- **解耦资源配置**：`public/data/config.json` 中 `assetBases` 按年映射资源地址，将来如迁移至 Cloudflare R2 等对象存储只需修改配置。

## 日常更新与策展

### 1. 增量导入新月份（本地）

```bash
# 导入指定月份
python scripts/ingest.py --months 2025-11,2026-01

# 或批量导入 2022 年 1 月起的所有月份
python scripts/ingest.py --all-from 2022-01
```

然后把新生成/更新的 `G:\ai-study\diaotu-assets-YYYY\` 推送到对应年份图库仓库，再把主仓库的 `public/data/` 推送至 `main` 即可自动上线。

### 2. 双模式策展台

- **本地模式**：运行 `npm run dev` 后访问 `http://127.0.0.1:5178/#/curate`，可直接扫描 `E:\弔图博物馆`、合并相邻连续系列（物理层叠重叠视窗展示）、拆散系列、新建并批量挂接历史事件专题（集体标注）、填写单图注释与镇馆之宝标记，一键保存并重建搜索索引。
- **线上馆长模式**：打开线上博物馆 `#/curate`，填入具备 `repo` 权限的 GitHub Personal Access Token（仅存于本机浏览器 `localStorage`），修改后直接 Commit 回主仓库触发自动部署。

### 3. 未来预留

- **AI 相邻初筛**：数据模型中预留 `aiDraft` 字段，且所有图片按保存时间紧邻排序，后续可直接接入多模态模型推荐连续系列与事件草案。
- **注册用户投稿**：`supabase/schema.sql` 已备好表结构；启用时只需在 Supabase 新建项目执行 SQL、创建 `pending-submissions` 桶，再配置 `config.json` 的 `supabase` 字段即可。
