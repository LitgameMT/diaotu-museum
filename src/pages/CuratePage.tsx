import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckSquare,
  Crown,
  FolderSync,
  Github,
  Layers,
  Plus,
  Save,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Unlink2,
} from 'lucide-react';
import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig, SearchEntry } from '../types';
import { loadMonthItems, resolveAssetUrl } from '../lib/data';
import { commitCuratedMonthToGitHub, getSavedGhToken, saveGhToken, verifyGhToken } from '../lib/githubApi';
import { SealStamp } from '../components/MuseumIcons';
import { ReviewQueuePanel } from '../components/ReviewQueuePanel';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
  seriesList: ExhibitSeries[];
  searchIndex: SearchEntry[];
  onUpdateHomepageConfig: (patch: {
    featuredTreasureIds?: string[];
    recommendedItemId?: string;
    recommendedNote?: string;
  }) => Promise<{ persisted: 'local' | 'github' | 'browser'; message: string }>;
  onCreateEvent: (input: {
    title: string;
    category: 'event' | 'ip';
    period?: string;
    aliases?: string[];
    description?: string;
    coverId?: string;
    itemIds?: string[];
  }) => Promise<{ event: HistoricalEvent; persisted: 'local' | 'github' | 'browser'; message: string }>;
  onUpdateEvent: (
    eventId: string,
    patch: {
      title: string;
      category: 'event' | 'ip';
      period?: string;
      aliases?: string[];
      description?: string;
    }
  ) => Promise<{ event: HistoricalEvent; persisted: 'local' | 'github' | 'browser'; message: string }>;
  onDataUpdated: (next: {
    months?: MonthMeta[];
    events?: HistoricalEvent[];
    series?: ExhibitSeries[];
    ym?: string;
    items?: ExhibitItem[];
  }) => void;
}

type LocalStatus = {
  available: boolean;
  archiveRoot?: string;
  archiveFolders?: string[];
};

export const CuratePage: React.FC<Props> = ({
  config,
  months,
  events,
  seriesList,
  searchIndex,
  onUpdateHomepageConfig,
  onCreateEvent,
  onUpdateEvent,
  onDataUpdated,
}) => {
  const [localStatus, setLocalStatus] = useState<LocalStatus>({ available: false });
  const [ghToken, setGhToken] = useState(getSavedGhToken());
  const [ghUser, setGhUser] = useState<{ login: string; canPush: boolean } | null>(null);
  const [modeNote, setModeNote] = useState('');

  const [selectedYm, setSelectedYm] = useState(months[months.length - 1]?.key || '');
  const [items, setItems] = useState<ExhibitItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // 本地增量导入月份输入
  const [ingestMonths, setIngestMonths] = useState('');
  const [ingesting, setIngesting] = useState(false);

  // 新建/编辑事件
  const [newEvTitle, setNewEvTitle] = useState('');
  const [newEvCategory, setNewEvCategory] = useState<'event' | 'ip'>('event');
  const [newEvAliases, setNewEvAliases] = useState('');
  const [newEvPeriod, setNewEvPeriod] = useState('');
  const [newEvDesc, setNewEvDesc] = useState('');
  const [evFeedback, setEvFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [evBusy, setEvBusy] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [batchEventId, setBatchEventId] = useState('');

  // 首页推荐自定义考据注释
  const [recNoteDraft, setRecNoteDraft] = useState(config.recommendedNote || '');
  useEffect(() => {
    setRecNoteDraft(config.recommendedNote || '');
  }, [config.recommendedNote]);

  const featuredIds = config.featuredTreasureIds || [];
  const searchById = useMemo(() => new Map(searchIndex.map((x) => [x.id, x])), [searchIndex]);
  const currentRecEntry = config.recommendedItemId ? searchById.get(config.recommendedItemId) : null;

  const moveFeatured = async (idx: number, dir: -1 | 1) => {
    const next = [...featuredIds];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    const res = await onUpdateHomepageConfig({ featuredTreasureIds: next });
    setModeNote(res.message);
  };

  const removeFeatured = async (id: string) => {
    const next = featuredIds.filter((x) => x !== id);
    const res = await onUpdateHomepageConfig({ featuredTreasureIds: next });
    setModeNote(res.message);
  };

  const addFeatured = async (id: string) => {
    const next = [id, ...featuredIds.filter((x) => x !== id)];
    const res = await onUpdateHomepageConfig({ featuredTreasureIds: next });
    setModeNote(`已将 ${id} 加入首页镇馆之宝展墙（当前共 ${next.length} 件）。` + res.message);
  };

  const setRecommended = async (id: string) => {
    const res = await onUpdateHomepageConfig({ recommendedItemId: id });
    setModeNote((id ? `已锁定 ${id} 为「今日馆藏推荐」。` : '已取消锁定，恢复每日自动轮换。') + res.message);
  };

  const saveRecommendedNote = async () => {
    const res = await onUpdateHomepageConfig({ recommendedNote: recNoteDraft.trim() });
    setModeNote(res.message);
  };

  // 本地策展端检测
  useEffect(() => {
    if (!import.meta.env.DEV) {
      setLocalStatus({ available: false });
      return;
    }
    fetch('/__curate/status')
      .then((r) => (r.ok ? r.json() : { available: false }))
      .then((data) => setLocalStatus(data))
      .catch(() => setLocalStatus({ available: false }));
  }, []);

  // 线上验证已保存的 Token
  useEffect(() => {
    if (!ghToken) {
      setGhUser(null);
      return;
    }
    verifyGhToken(ghToken, config)
      .then((u) => setGhUser(u))
      .catch(() => setGhUser(null));
  }, [ghToken, config]);

  useEffect(() => {
    if (!selectedYm && months.length > 0) {
      setSelectedYm(months[months.length - 1].key);
    }
  }, [months, selectedYm]);

  useEffect(() => {
    if (!selectedYm) return;
    loadMonthItems(selectedYm)
      .then((data) => {
        setItems(data);
        setSelectedIds([]);
        setEditingId(data[0]?.id || null);
        setDirty(false);
      })
      .catch(() => setItems([]));
  }, [selectedYm]);

  const activeItem = useMemo(() => items.find((x) => x.id === editingId) || null, [items, editingId]);
  const canEdit = localStatus.available || Boolean(ghUser?.canPush);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAdjacentRange = () => {
    if (selectedIds.length < 2) return;
    const indices = selectedIds
      .map((id) => items.findIndex((it) => it.id === id))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    const min = indices[0];
    const max = indices[indices.length - 1];
    setSelectedIds(items.slice(min, max + 1).map((it) => it.id));
  };

  // 将选中相邻图合并为一个连续系列
  const handleMergeSeries = () => {
    if (selectedIds.length < 2) {
      setModeNote('请至少勾选 2 张连续图片再合并为系列。');
      return;
    }
    const orderedIds = items.filter((it) => selectedIds.includes(it.id)).map((it) => it.id);
    const title = window.prompt('输入该连续系列标题（可留空，后续可改）：', '') ?? '';
    const sid = `SR-${selectedYm.replace('-', '')}-${Date.now().toString(36).slice(-4)}`;
    const nextItems = items.map((it) => {
      const pos = orderedIds.indexOf(it.id);
      if (pos === -1) return it;
      return { ...it, seriesId: sid, seriesOrder: pos + 1 };
    });
    const nextSeries: ExhibitSeries[] = [
      ...seriesList,
      { id: sid, title: title.trim(), caption: '', ym: selectedYm, itemIds: orderedIds, eventIds: [] },
    ];
    setItems(nextItems);
    onDataUpdated({ series: nextSeries });
    setDirty(true);
    setModeNote(`已将 ${orderedIds.length} 张图合并为系列 ${sid}（记得点击「保存并同步」）。`);
  };

  // 拆散选中图片所在的系列
  const handleUnmergeSeries = () => {
    const affectedSids = new Set(
      items.filter((it) => selectedIds.includes(it.id) && it.seriesId).map((it) => it.seriesId as string)
    );
    if (affectedSids.size === 0) {
      setModeNote('当前选中图片不属于任何连续系列。');
      return;
    }
    const nextItems = items.map((it) =>
      it.seriesId && affectedSids.has(it.seriesId) ? { ...it, seriesId: null, seriesOrder: null } : it
    );
    const nextSeries = seriesList.filter((s) => !affectedSids.has(s.id));
    setItems(nextItems);
    onDataUpdated({ series: nextSeries });
    setDirty(true);
    setModeNote(`已拆散 ${affectedSids.size} 个连续系列（记得保存）。`);
  };

  const handleStartEditEvent = (ev: HistoricalEvent) => {
    setEditingEventId(ev.id);
    setNewEvTitle(ev.title || '');
    setNewEvCategory(ev.category === 'ip' ? 'ip' : 'event');
    setNewEvPeriod(ev.period || '');
    setNewEvAliases((ev.aliases || []).join(', '));
    setNewEvDesc(ev.description || '');
    setEvFeedback(null);
  };

  const handleCancelEditEvent = () => {
    setEditingEventId(null);
    setNewEvTitle('');
    setNewEvCategory('event');
    setNewEvPeriod('');
    setNewEvAliases('');
    setNewEvDesc('');
    setEvFeedback(null);
  };

  // 新建或保存编辑的历史事件专题（立即保存 events.json + 就地给出醒目反馈）
  const handleCreateEvent = async () => {
    const cleanTitle = newEvTitle.trim();
    if (!cleanTitle) {
      setEvFeedback({ kind: 'err', text: '请先在上方「专题名称 *」输入框填写名称（例如：AI笑话）。' });
      setModeNote('请先填写专题名称。');
      return;
    }
    const parsedAliases = newEvAliases
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    setEvBusy(true);
    setEvFeedback(null);
    try {
      if (editingEventId) {
        const { message } = await onUpdateEvent(editingEventId, {
          title: cleanTitle,
          category: newEvCategory,
          period: newEvPeriod.trim() || selectedYm,
          aliases: parsedAliases,
          description: newEvDesc.trim(),
        });
        setEditingEventId(null);
        setNewEvTitle('');
        setNewEvAliases('');
        setNewEvPeriod('');
        setNewEvDesc('');
        setEvFeedback({ kind: 'ok', text: message });
        setModeNote(message);
        return;
      }
      const { event: ev, message } = await onCreateEvent({
        title: cleanTitle,
        category: newEvCategory,
        period: newEvPeriod.trim() || selectedYm,
        aliases: parsedAliases,
        description: newEvDesc.trim(),
        coverId: selectedIds[0] || items[0]?.id || '',
        itemIds: [...selectedIds],
      });
      if (selectedIds.length > 0) {
        const nextItems = items.map((it) =>
          selectedIds.includes(it.id)
            ? { ...it, eventIds: Array.from(new Set([...(it.eventIds || []), ev.id])) }
            : it
        );
        setItems(nextItems);
        setDirty(true);
      }
      setBatchEventId(ev.id);
      setNewEvTitle('');
      setNewEvAliases('');
      setNewEvPeriod('');
      setNewEvDesc('');
      setEvFeedback({ kind: 'ok', text: message });
      setModeNote(message);
    } catch (e: any) {
      const msg = `${editingEventId ? '保存修改失败' : '创建失败'}：${e?.message || e}`;
      setEvFeedback({ kind: 'err', text: msg });
      setModeNote(msg);
    } finally {
      setEvBusy(false);
    }
  };

  // 批量把选中图片挂接到已有历史事件（集体标注）
  const handleBatchAttachEvent = () => {
    if (!batchEventId || selectedIds.length === 0) {
      setModeNote('请先勾选图片并选择要挂接的历史事件。');
      return;
    }
    const nextItems = items.map((it) =>
      selectedIds.includes(it.id)
        ? { ...it, eventIds: Array.from(new Set([...(it.eventIds || []), batchEventId])) }
        : it
    );
    const nextEvents = events.map((ev) => {
      if (ev.id !== batchEventId) return ev;
      const merged = Array.from(new Set([...ev.itemIds, ...selectedIds]));
      return { ...ev, itemIds: merged, coverId: ev.coverId || selectedIds[0] };
    });
    setItems(nextItems);
    onDataUpdated({ events: nextEvents });
    setDirty(true);
    setModeNote(`已将 ${selectedIds.length} 张图批量标注到所选事件（记得保存）。`);
  };

  const handleDeleteEvent = (evId: string) => {
    if (!window.confirm('确定删除该专题展厅？（不会删除图片本身）')) return;
    if (editingEventId === evId) handleCancelEditEvent();
    const nextEvents = events.filter((e) => e.id !== evId);
    const nextItems = items.map((it) => ({
      ...it,
      eventIds: (it.eventIds || []).filter((id) => id !== evId),
    }));
    onDataUpdated({ events: nextEvents });
    setItems(nextItems);
    setDirty(true);
  };

  const patchActiveItem = (patch: Partial<ExhibitItem>) => {
    if (!activeItem) return;
    const next = items.map((it) => (it.id === activeItem.id ? { ...it, ...patch } : it));
    setItems(next);
    setDirty(true);
  };

  // 保存并同步（自动判断本地模式 / 线上馆长模式）
  const handleSave = async () => {
    if (!selectedYm) return;
    setSaving(true);
    setModeNote('');
    try {
      if (localStatus.available) {
        const res1 = await fetch('/__curate/save-month', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ym: selectedYm, items }),
        });
        if (!res1.ok) throw new Error(await res1.text());
        const res2 = await fetch('/__curate/save-meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events, series: seriesList, months }),
        });
        if (!res2.ok) throw new Error(await res2.text());
        onDataUpdated({ ym: selectedYm, items });
        setDirty(false);
        setModeNote(`已保存到本地仓库 public/data/items/${selectedYm}.json 并重建检索索引！`);
      } else if (ghUser?.canPush && ghToken) {
        await commitCuratedMonthToGitHub(
          ghToken,
          config,
          selectedYm,
          items,
          months,
          events,
          seriesList,
          async (_ym, updatedItems) => {
            const existing = await fetch('./data/search-index.json').then((r) => r.json());
            const filtered = existing.filter((x: any) => x.ym !== selectedYm);
            const added = updatedItems.map((it) => ({
              id: it.id,
              catalogNo: it.catalogNo,
              ym: it.ym,
              title: it.title || '',
              caption: it.caption || '',
              eventIds: it.eventIds || [],
              seriesId: it.seriesId || null,
              thumbPath: it.thumbPath,
              year: it.year,
              month: it.month,
              animated: Boolean(it.animated),
              isTreasure: Boolean(it.isTreasure),
            }));
            return [...filtered, ...added];
          }
        );
        onDataUpdated({ ym: selectedYm, items });
        setDirty(false);
        setModeNote('已直接提交至 GitHub 主仓库，Actions 将自动重新部署线上博物馆！');
      } else {
        setModeNote('当前为只读模式：请在本地运行 npm run dev 或填入有 push 权限的 GitHub Token。');
      }
    } catch (e: any) {
      setModeNote(`保存失败：${e?.message || e}`);
    } finally {
      setSaving(false);
    }
  };

  // 本地增量压图导入
  const handleIngest = async () => {
    if (!/^\d{4}-\d{2}(,\d{4}-\d{2})*$/.test(ingestMonths.trim())) {
      setModeNote('请输入正确格式，例如 2023-05 或 2025-10,2025-11');
      return;
    }
    setIngesting(true);
    setModeNote('正在扫描 E:\\弔图博物馆 并压缩生成 WebP...');
    try {
      const res = await fetch('/__curate/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ months: ingestMonths.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入失败');
      setModeNote(`导入完成：\n${data.stdout}`);
      setTimeout(() => window.location.reload(), 1200);
    } catch (e: any) {
      setModeNote(`导入失败：${e?.message || e}`);
    } finally {
      setIngesting(false);
    }
  };

  const handleSaveToken = async () => {
    saveGhToken(ghToken);
    if (!ghToken.trim()) {
      setGhUser(null);
      setModeNote('已清除浏览器保存的 GitHub Token。');
      return;
    }
    try {
      const u = await verifyGhToken(ghToken, config);
      setGhUser(u);
      setModeNote(
        u.canPush
          ? `已连接馆长账号 @${u.login}（具备写入权限），编辑后可直传 GitHub。`
          : `已验证账号 @${u.login}，但无该仓库写入权限。`
      );
    } catch (e: any) {
      setGhUser(null);
      setModeNote(String(e?.message || e));
    }
  };

  return (
    <main className="container hall-main curate-page">
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text="策" size={38} />
          <div>
            <h1>双模式策展台</h1>
            <p className="hall-subtitle">
              {localStatus.available
                ? '已连接本地策展服务：可直接读写 E:\\弔图博物馆 与主仓库 JSON。'
                : ghUser?.canPush
                  ? `已启用线上馆长模式（@${ghUser.login}）：修改后直接 Commit 回 GitHub 仓库。`
                  : '支持本地策展与线上 GitHub Token 馆长模式。按保存时间相邻排列，便于勾选连续系列。'}
            </p>
          </div>
        </div>

        <button
          type="button"
          className="btn-primary"
          disabled={!canEdit || saving || !dirty}
          onClick={handleSave}
        >
          <Save size={16} />
          <span>{saving ? '保存中...' : dirty ? '保存并同步更改' : '已同步'}</span>
        </button>
      </div>

      {modeNote && <div className="curate-notice">{modeNote}</div>}

      <ReviewQueuePanel
        config={config}
        months={months}
        events={events}
        ghToken={ghToken}
        ghCanPush={Boolean(ghUser?.canPush)}
        onApprovedHint={(msg) => setModeNote(msg)}
      />

      {/* 首页镇馆之宝 & 今日馆藏推荐 管理面板 */}
      <section className="curate-box curate-showcase-panel">
        <div className="curate-showcase-head">
          <h3>
            <Crown size={16} />
            首页「镇馆之宝」与「今日馆藏推荐」
          </h3>
          <span className="curate-box-desc">
            可在下方选中任意展品一键加入，或在展品详情页直接点击「设为镇馆之宝 / 设为馆藏推荐」。
          </span>
        </div>

        <div className="curate-showcase-grid">
          <div className="curate-showcase-col">
            <div className="curate-sub-title">
              <Crown size={14} /> 镇馆之宝展墙（已置顶 {featuredIds.length} 件 · 不限数量，超过 8 件自动横幅滚动）
            </div>
            {featuredIds.length === 0 ? (
              <p className="curate-hint">暂未手动置顶，首页会自动从「镇馆标记」展品中补齐 8 张。</p>
            ) : (
              <div className="curate-featured-strip">
                {featuredIds.map((fid, idx) => {
                  const ent = searchById.get(fid);
                  return (
                    <div key={fid} className="curate-featured-item">
                      {ent ? (
                        <img
                          src={resolveAssetUrl(config, ent.year, ent.thumbPath)}
                          alt={ent.title || ent.catalogNo}
                        />
                      ) : (
                        <div className="curate-featured-missing">{fid}</div>
                      )}
                      <span className="tabular">{ent?.catalogNo || fid}</span>
                      <div className="curate-featured-ops">
                        <button type="button" onClick={() => moveFeatured(idx, -1)} disabled={idx === 0} title="左移">
                          <ArrowLeft size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveFeatured(idx, 1)}
                          disabled={idx === featuredIds.length - 1}
                          title="右移"
                        >
                          <ArrowRight size={12} />
                        </button>
                        <button type="button" onClick={() => removeFeatured(fid)} title="移出">
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="curate-showcase-col">
            <div className="curate-sub-title">
              <Star size={14} /> 今日馆藏推荐主卡
            </div>
            <div className="curate-rec-box">
              {currentRecEntry ? (
                <div className="curate-rec-preview">
                  <img
                    src={resolveAssetUrl(config, currentRecEntry.year, currentRecEntry.thumbPath)}
                    alt={currentRecEntry.catalogNo}
                  />
                  <div>
                    <strong className="tabular">{currentRecEntry.catalogNo}</strong>
                    <p>{currentRecEntry.title || '未命名展品'}</p>
                    <button type="button" className="inline-link-btn" onClick={() => setRecommended('')}>
                      取消锁定（恢复每日轮换）
                    </button>
                  </div>
                </div>
              ) : (
                <p className="curate-hint">当前为按日自动轮换模式。点击下方任意展品后在右侧点「设为馆藏推荐」即可锁定。</p>
              )}
              <textarea
                rows={2}
                value={recNoteDraft}
                onChange={(e) => setRecNoteDraft(e.target.value)}
                placeholder="可选：覆盖首页推荐卡显示的考据注释（留空则读取展品自带注释）"
              />
              <button type="button" className="btn-ghost compact" onClick={saveRecommendedNote}>
                <Save size={14} />
                保存推荐考据注释
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 连接模式面板：本地增量导入 或 线上 GitHub Token */}
      <div className="curate-top-panels">
        {localStatus.available ? (
          <section className="curate-box">
            <h3>
              <FolderSync size={16} />
              本地图库增量导入
            </h3>
            <p className="curate-box-desc">
              图源：<code>{localStatus.archiveRoot}</code>（已发现 {localStatus.archiveFolders?.length || 0} 个月份文件夹）
            </p>
            <div className="curate-inline-row">
              <input
                type="text"
                value={ingestMonths}
                onChange={(e) => setIngestMonths(e.target.value)}
                placeholder="输入月份，如 2025-11,2026-01"
              />
              <button type="button" className="btn-ghost compact" onClick={handleIngest} disabled={ingesting}>
                {ingesting ? '压缩中...' : '扫描导入'}
              </button>
            </div>
            <p className="curate-hint">
              AI 初筛预留位：未来接入视觉模型后，将基于相邻保存窗口自动推荐连续系列与事件草案。
            </p>
          </section>
        ) : (
          <section className="curate-box">
            <h3>
              <Github size={16} />
              线上馆长模式（GitHub Token）
            </h3>
            <p className="curate-box-desc">
              Token 仅保存在本机浏览器 <code>localStorage</code>，不会发送给任何第三方服务器。
            </p>
            <div className="curate-inline-row">
              <input
                type="password"
                value={ghToken}
                onChange={(e) => setGhToken(e.target.value)}
                placeholder="填入具备 repo 权限的 GitHub PAT"
              />
              <button type="button" className="btn-ghost compact" onClick={handleSaveToken}>
                验证连接
              </button>
            </div>
          </section>
        )}

        <section className="curate-box">
          <h3>
            <Tag size={16} />
            专题展厅（重大事件 / IP 与圈层梗）
          </h3>
          {editingEventId && (
            <div className="curate-editing-banner">
              <span>
                正在编辑专题：
                <strong>
                  {events.find((e) => e.id === editingEventId)?.category === 'ip' ? 'IP' : '事件'} ·{' '}
                  {events.find((e) => e.id === editingEventId)?.title}
                </strong>
              </span>
              <button type="button" className="btn-ghost compact" onClick={handleCancelEditEvent}>
                取消编辑
              </button>
            </div>
          )}
          <div className="curate-event-form is-labeled">
            <label className="curate-field">
              <span>专题名称 <em className="req-star">*</em></span>
              <input
                type="text"
                value={newEvTitle}
                onChange={(e) => {
                  setNewEvTitle(e.target.value);
                  if (evFeedback?.kind === 'err') setEvFeedback(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreateEvent();
                  }
                }}
                placeholder="例如：AI笑话、原神、黑神话：悟空"
              />
            </label>
            <label className="curate-field">
              <span>专题类型</span>
              <select
                value={newEvCategory}
                onChange={(e) => setNewEvCategory(e.target.value as 'event' | 'ip')}
                aria-label="专题类型"
              >
                <option value="event">重大事件</option>
                <option value="ip">IP 与圈层梗</option>
              </select>
            </label>
            <label className="curate-field">
              <span>时期（可选）</span>
              <input
                type="text"
                value={newEvPeriod}
                onChange={(e) => setNewEvPeriod(e.target.value)}
                placeholder="如 2024.08 或 2022 至今"
              />
            </label>
            <label className="curate-field">
              <span>别名/关键词（可选）</span>
              <input
                type="text"
                value={newEvAliases}
                onChange={(e) => setNewEvAliases(e.target.value)}
                placeholder="逗号分隔，供 AI 匹配"
              />
            </label>
            <label className="curate-field">
              <span>专题总注（可选）</span>
              <input
                type="text"
                value={newEvDesc}
                onChange={(e) => setNewEvDesc(e.target.value)}
                placeholder="一句话介绍该专题"
              />
            </label>
            <div className="curate-ev-btn-row">
              <button
                type="button"
                className="btn-primary compact curate-create-ev-btn"
                disabled={evBusy}
                onClick={() => void handleCreateEvent()}
              >
                {editingEventId ? <Save size={14} /> : <Plus size={14} />}
                {evBusy
                  ? editingEventId
                    ? '保存中...'
                    : '创建中...'
                  : editingEventId
                    ? '保存修改'
                    : '创建专题'}
              </button>
              {editingEventId && (
                <button
                  type="button"
                  className="btn-ghost compact"
                  disabled={evBusy}
                  onClick={handleCancelEditEvent}
                >
                  取消
                </button>
              )}
            </div>
          </div>
          {evFeedback && (
            <p className={`curate-ev-feedback is-${evFeedback.kind}`}>{evFeedback.text}</p>
          )}
          {events.length > 0 && (() => {
            const eventGroup = events.filter((e) => e.category !== 'ip');
            const ipGroup = events.filter((e) => e.category === 'ip');
            const renderChip = (ev: HistoricalEvent) => {
              const isEditing = editingEventId === ev.id;
              return (
                <div
                  key={ev.id}
                  className={`curate-event-chip is-editable ${ev.category === 'ip' ? 'is-ip' : 'is-event'} ${isEditing ? 'is-editing' : ''}`}
                  role="button"
                  tabIndex={0}
                  title="点击编辑此专题"
                  onClick={() => handleStartEditEvent(ev)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleStartEditEvent(ev);
                    }
                  }}
                >
                  <span>
                    {ev.title}（{ev.itemIds.length}）
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteEvent(ev.id);
                    }}
                    aria-label="删除专题"
                    title="删除专题"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            };
            return (
              <div className="curate-event-groups">
                {eventGroup.length > 0 && (
                  <div className="curate-ev-group">
                    <div className="curate-ev-group-head is-event">
                      重大事件（{eventGroup.length}）
                    </div>
                    <div className="curate-event-chips">{eventGroup.map(renderChip)}</div>
                  </div>
                )}
                {ipGroup.length > 0 && (
                  <div className="curate-ev-group">
                    <div className="curate-ev-group-head is-ip">
                      IP 与圈层梗（{ipGroup.length}）
                    </div>
                    <div className="curate-event-chips">{ipGroup.map(renderChip)}</div>
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      </div>

      {/* 批量操作工具栏 */}
      <div className="curate-batch-bar">
        <select value={selectedYm} onChange={(e) => setSelectedYm(e.target.value)} aria-label="切换策展月份">
          {months.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}（{m.count} 张）
            </option>
          ))}
        </select>

        <span className="tabular curate-sel-count">已勾选 {selectedIds.length} 张</span>

        <button type="button" className="btn-ghost compact" onClick={selectAdjacentRange} disabled={selectedIds.length < 2}>
          <CheckSquare size={14} />
          补全首尾区间
        </button>

        <button type="button" className="btn-ghost compact" onClick={handleMergeSeries} disabled={selectedIds.length < 2}>
          <Layers size={14} />
          合并为连续系列
        </button>

        <button type="button" className="btn-ghost compact" onClick={handleUnmergeSeries} disabled={selectedIds.length === 0}>
          <Unlink2 size={14} />
          拆散系列
        </button>

        <div className="curate-batch-event">
          <select value={batchEventId} onChange={(e) => setBatchEventId(e.target.value)}>
            <option value="">选择历史事件...</option>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
          <button type="button" className="btn-ghost compact" onClick={handleBatchAttachEvent} disabled={!batchEventId || selectedIds.length === 0}>
            批量挂事件
          </button>
        </div>

        <button
          type="button"
          className="btn-ghost compact"
          onClick={() => setModeNote('AI 相邻初筛模块将在后续接入，当前已按保存时间顺序紧邻排列，方便人工批量框选。')}
        >
          <Sparkles size={14} />
          AI 初筛（待接入）
        </button>
      </div>

      {/* 主工作区：左图墙（相邻排列） + 右单图编辑卡 */}
      <div className="curate-workspace">
        <div className="curate-grid">
          {items.map((it) => {
            const checked = selectedIds.includes(it.id);
            const active = editingId === it.id;
            return (
              <div
                key={it.id}
                className={`curate-tile ${checked ? 'is-checked' : ''} ${active ? 'is-active' : ''}`}
                onClick={() => setEditingId(it.id)}
              >
                <div className="curate-tile-img">
                  <img src={resolveAssetUrl(config, it.year, it.thumbPath)} alt={it.catalogNo} loading="lazy" />
                  <input
                    type="checkbox"
                    checked={checked}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleSelect(it.id)}
                    aria-label={`勾选 ${it.catalogNo}`}
                  />
                  {it.seriesId && <span className="curate-series-dot">系</span>}
                  {it.isTreasure && <span className="curate-treasure-dot">镇</span>}
                </div>
                <div className="curate-tile-meta">
                  <span className="tabular">#{String(it.order).padStart(3, '0')}</span>
                  <span className="curate-tile-note">{it.title || it.caption || (it.eventIds.length ? '已挂事件' : '')}</span>
                </div>
              </div>
            );
          })}
        </div>

        <aside className="curate-editor">
          {activeItem ? (
            <>
              <h3>{activeItem.catalogNo}</h3>
              <img
                className="curate-editor-preview"
                src={resolveAssetUrl(config, activeItem.year, activeItem.thumbPath)}
                alt={activeItem.catalogNo}
              />
              <label>
                <span>展品标题</span>
                <input
                  type="text"
                  value={activeItem.title}
                  onChange={(e) => patchActiveItem({ title: e.target.value })}
                  placeholder="可选，如：某著名表情包起源"
                />
              </label>
              <label>
                <span>历史注释 / 梗解析</span>
                <textarea
                  rows={5}
                  value={activeItem.caption}
                  onChange={(e) => patchActiveItem({ caption: e.target.value })}
                  placeholder="记录这张图反映的历史事件、语境或笑点..."
                />
              </label>
              <label>
                <span>保存品相</span>
                <input
                  type="text"
                  value={activeItem.condition}
                  onChange={(e) => patchActiveItem({ condition: e.target.value })}
                />
              </label>
              <label className="check-toggle">
                <input
                  type="checkbox"
                  checked={activeItem.isTreasure}
                  onChange={(e) => patchActiveItem({ isTreasure: e.target.checked })}
                />
                <span>标记为「镇馆之宝」档案印记</span>
              </label>
              <div className="curate-home-quick-btns">
                <button
                  type="button"
                  className={`btn-ghost compact ${featuredIds.includes(activeItem.id) ? 'is-accent-active' : ''}`}
                  onClick={() =>
                    featuredIds.includes(activeItem.id)
                      ? removeFeatured(activeItem.id)
                      : addFeatured(activeItem.id)
                  }
                >
                  <Crown size={14} />
                  <span>{featuredIds.includes(activeItem.id) ? '移出首页展墙' : '置顶首页展墙'}</span>
                </button>
                <button
                  type="button"
                  className={`btn-ghost compact ${config.recommendedItemId === activeItem.id ? 'is-accent-active' : ''}`}
                  onClick={() =>
                    setRecommended(config.recommendedItemId === activeItem.id ? '' : activeItem.id)
                  }
                >
                  <Star size={14} />
                  <span>{config.recommendedItemId === activeItem.id ? '取消馆藏推荐' : '设为馆藏推荐'}</span>
                </button>
              </div>
              <div className="curate-editor-info tabular">
                <div>保存时间：{activeItem.capturedAt}</div>
                <div>原文件名：{activeItem.originalName}</div>
                <div>所属系列：{activeItem.seriesId || '单张'}</div>
                <div>关联事件：{activeItem.eventIds.length} 个</div>
              </div>
            </>
          ) : (
            <p className="search-empty">点击左侧任意展品即可编辑标题、注释与镇馆标记。</p>
          )}
        </aside>
      </div>
    </main>
  );
};
