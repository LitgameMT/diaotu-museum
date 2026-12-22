# 弔图博物馆

> 昔人修史于竹帛，今人留影于梗图。编纂新世代的互联网记忆。

- 线上地址：<https://litgamemt.github.io/diaotu-museum/>
- 关联博客：<https://litgamemt.github.io/>
- 馆长 / 维护者：**白玖**

## 架构说明（方案 C + Supabase 投稿暂存）

- **主仓库 `diaotu-museum`**：纯静态前端代码 + `public/data/` 编目 JSON（按月拆片，永远轻盈几 MB）。
- **按年拆分图库仓库**：`diaotu-assets-2020` ～ `diaotu-assets-2026` 共 7 仓（8,293 张有效图片，原始 1.92 GB 压至 ~708 MB；保留动图原动画，自动解码 HEIC 伪装 png，跳过 `.mp4`）。
- **馆外征集与审核放行**：Supabase 项目 `diaotu-museum` 仅用于注册登录、暂存待审投稿记录（`public.submissions`）与待审图片（`pending-submissions` 桶）。馆长批准后自动推入对应年度 GitHub 图库仓库并清理暂存。

## 日常更新与 AI 智能策展

### 1. 增量导入新月份（本地）

```bash
# 导入指定月份
python scripts/ingest.py --months 2026-02

# 或全量/按起始月扫描（自动复用已有产物与人工注记）
python scripts/ingest.py --all-from 2022-01 --workers 6
```

### 2. AI 自动筛选与策展（智谱 GLM-OCR + 美团 LongCat-2.5）

在本地创建 `.env.local`（已被 `.gitignore` 忽略，绝不上传 GitHub）：

```env
LONGCAT_API_KEY=你的LongCat密钥
LONGCAT_BASE_URL=https://api.longcat.chat/openai/v1
LONGCAT_MODEL=LongCat-2.5
ZHIPU_API_KEY=你的智谱密钥
ZHIPU_OCR_URL=https://open.bigmodel.cn/api/paas/v4/layout_parsing
```

运行断点续跑流水线：

```bash
# 对指定月份跑 AI 筛选并直接写入标题/注释/历史事件/连续系列
python scripts/ai_curate.py --months 2025-12,2026-01 --batch-size 3 --apply

# 先试跑前 12 张仅存 aiDraft 供策展台审校
python scripts/ai_curate.py --months 2025-12 --limit 12 --batch-size 3
```

**实测经验参数**：
- `LongCat-2.5` 思考模式默认开启且消耗较多 `reasoning_tokens`，脚本已设 `max_tokens=6000` 并默认 `--batch-size 3`。
- 遇内容审核拦截（`security_audit_fail`）时，脚本自动降级为单张调用，隔离跳过被拦截的那一张，不影响同批正常图片。
- 智谱 `GLM-OCR` 不接受 WebP 输入，脚本自动在内存中转 JPEG Base64 提交并缓存 OCR 结果至 `scripts/.ai_cache/ocr/`。

### 3. 双模式策展与馆外投稿审核

- **馆外征集（`#/contribute`）**：访客使用邮箱注册/登录后可按目标年月或历史事件投递梗图，状态实时可见（待审 / 已入馆 / 未通过）。
- **审核放行（`#/curate`）**：馆长账号（`1335179168@qq.com`）登录审核队列并验证 GitHub Token 后，点击「批准入馆」即可自动推图入年度仓库、更新 JSON 并清理 Supabase 暂存。
- **表结构文件**：[supabase/schema.sql](supabase/schema.sql)。
