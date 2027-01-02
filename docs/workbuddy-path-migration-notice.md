# 弔图博物馆 · 路径迁移更新通知（给 WorkBuddy）

> **更新日期**：2027-01-02  
> **变更原因**：按白玖要求，原散落在 `G:\ai-study\` 下的主仓库与 7 个年份图库仓库，已**统一迁移合并**到工作区 `G:\workai\diaotu\` 下。  
> **兼容性**：8 个目录之间保持原有的**同级兄弟关系**，`vite.config.ts`、`scripts/ingest.py`、`scripts/merge_audit_results.py`、`scripts/longcat_audit.py`、`scripts/audit_dashboard.py` 等脚本内部均使用相对路径，**逻辑无需改动即可直接运行**。

---

## 一、新旧路径对照表

| 内容 | 旧路径（已移除，无残留） | 新路径（唯一有效） |
| --- | --- | --- |
| **统一父目录** | `G:\ai-study\` | **`G:\workai\diaotu\`** |
| **主仓库** | `G:\ai-study\diaotu-museum` | **`G:\workai\diaotu\diaotu-museum`** |
| 2020 图库 | `G:\ai-study\diaotu-assets-2020` | `G:\workai\diaotu\diaotu-assets-2020` |
| 2021 图库 | `G:\ai-study\diaotu-assets-2021` | `G:\workai\diaotu\diaotu-assets-2021` |
| 2022 图库 | `G:\ai-study\diaotu-assets-2022` | `G:\workai\diaotu\diaotu-assets-2022` |
| **2023 图库** | `G:\ai-study\diaotu-assets-2023` | **`G:\workai\diaotu\diaotu-assets-2023`** |
| 2024 图库 | `G:\ai-study\diaotu-assets-2024` | `G:\workai\diaotu\diaotu-assets-2024` |
| 2025 图库 | `G:\ai-study\diaotu-assets-2025` | `G:\workai\diaotu\diaotu-assets-2025` |
| 2026 图库 | `G:\ai-study\diaotu-assets-2026` | `G:\workai\diaotu\diaotu-assets-2026` |
| 2023 交接文档 | `G:\ai-study\diaotu-museum\docs\audit-2023-handoff.md` | `G:\workai\diaotu\diaotu-museum\docs\audit-2023-handoff.md` |
| 热词交接文档 | `G:\ai-study\diaotu-museum\docs\hotwords-handoff.md` | `G:\workai\diaotu\diaotu-museum\docs\hotwords-handoff.md` |
| 合并脚本 | `G:\ai-study\diaotu-museum\scripts\merge_audit_results.py` | `G:\workai\diaotu\diaotu-museum\scripts\merge_audit_results.py` |
| `.env.local` | 随主仓库自动迁入 | `G:\workai\diaotu\diaotu-museum\.env.local`（密钥未变动） |

> `G:\ai-study\` 中原有的其他学术文件夹（如 `baijiu-blog`、`弹塑性力学`、`地质灾害与防治` 等）均未改动。

---

## 二、已同步更新的清单（无需 WorkBuddy 重做）

1. **8 个本地 Git 仓库**：已整体原子移动至 `G:\workai\diaotu\`，`remote` 与工作树均正常且干净。
2. **代码注释与文档**：已更新 `vite.config.ts`、`scripts/ingest.py`、`src/lib/data.ts`、`docs/audit-2023-handoff.md` 与本地 `docs/hotwords-handoff.md`。
3. **`%TEMP%\diaotu_2023_work\` 临时工作目录**：
   - 全部 **`92` 个 `manifest_*.json`** 已原地批量替换路径并校验通过（`missing imagePaths=0`）。
   - `INSTRUCTIONS.md` 与 `make_manifests.py` 内的旧路径也已同步替换。

---

## 三、继续执行 2023 验核前的提醒

1. **先处理未合并的批次**：迁移时发现 `%TEMP%\diaotu_2023_work\result_2023-08_p10.json`（`19` 条）尚未合并进 `scripts/.ai_cache/longcat_audit/2023-08.json`，直接先合并即可，不要重跑：
   ```powershell
   $py = "F:\AppData\workbuddy\.workbuddy\binaries\python\envs\default\Scripts\python.exe"
   & $py "G:\workai\diaotu\diaotu-museum\scripts\merge_audit_results.py" "$env:TEMP\diaotu_2023_work\result_2023-08_p10.json"
   ```
2. **之后所有 Git / Python 命令改用新路径** `G:\workai\diaotu\diaotu-museum`：
   ```powershell
   git -C G:\workai\diaotu\diaotu-museum fetch origin main
   git -C G:\workai\diaotu\diaotu-museum merge --no-edit origin/main
   ```
3. **继续遵守原有红线**：不碰热词文件、不打印任何密钥、保护 `humanVerified` 与 `manual_revisions.json`、临时文件继续放 `%TEMP%\diaotu_2023_work\` 并在收尾后清理。
