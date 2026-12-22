import React, { useEffect, useState } from 'react';
import { Check, Inbox, X } from 'lucide-react';
import type { ExhibitItem, HistoricalEvent, MonthMeta, MuseumConfig } from '../types';
import { loadMonthItems } from '../lib/data';
import { commitCuratedMonthToGitHub, putBinaryAssetToYearRepo } from '../lib/githubApi';
import { CURATOR_EMAIL, getSubmissionPublicUrl, getSupabase, type SubmissionRecord } from '../lib/supabase';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
  ghToken: string;
  ghCanPush: boolean;
  onApprovedHint: (msg: string) => void;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export const ReviewQueuePanel: React.FC<Props> = ({
  config,
  months,
  events,
  ghToken,
  ghCanPush,
  onApprovedHint,
}) => {
  const sb = getSupabase(config);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [email, setEmail] = useState(CURATOR_EMAIL);
  const [password, setPassword] = useState('');
  const [queue, setQueue] = useState<SubmissionRecord[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    if (!sb) return;
    sb.auth.getUser().then(({ data }) => setUserEmail(data.user?.email || null));
    const { data: sub } = sb.auth.onAuthStateChange((_ev, s) => setUserEmail(s?.user?.email || null));
    return () => sub.subscription.unsubscribe();
  }, [sb]);

  const isCurator = userEmail === CURATOR_EMAIL;

  const refreshQueue = async () => {
    if (!sb || !isCurator) return;
    const { data, error } = await sb
      .from('submissions')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true });
    if (error) {
      setStatusMsg(`拉取队列失败：${error.message}`);
      return;
    }
    setQueue((data as SubmissionRecord[]) || []);
  };

  useEffect(() => {
    if (isCurator) void refreshQueue();
  }, [isCurator]);

  if (!sb) return null;

  const handleCuratorLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg('');
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setStatusMsg(`登录失败：${error.message}`);
    } else {
      setPassword('');
    }
  };

  const handleApprove = async (sub: SubmissionRecord) => {
    if (!ghCanPush || !ghToken) {
      setStatusMsg('请先在左侧验证具备写入权限的 GitHub Token，才能把批准的图片正式入馆！');
      return;
    }
    setBusyId(sub.id);
    setStatusMsg('');
    try {
      const publicUrl = getSubmissionPublicUrl(config, sub.storage_path);
      const imgRes = await fetch(publicUrl);
      if (!imgRes.ok) throw new Error('拉取暂存图片失败');
      const buf = await imgRes.arrayBuffer();
      const b64 = arrayBufferToBase64(buf);

      const [yearStr, monthStr] = sub.target_ym.split('-');
      const year = Number(yearStr);
      const month = Number(monthStr);
      const existingItems = await loadMonthItems(sub.target_ym).catch(() => [] as ExhibitItem[]);
      const nextOrder = existingItems.reduce((m, it) => Math.max(m, it.order), 0) + 1;
      const catalogNo = `DT-${year}${monthStr}-${String(nextOrder).padStart(3, '0')}`;
      const ext = sub.file_ext || '.jpg';
      const relPath = `contrib/${sub.target_ym}/${catalogNo}${ext}`;

      await putBinaryAssetToYearRepo(
        ghToken,
        config.repoOwner,
        year,
        relPath,
        b64,
        `approve(${sub.target_ym}): add contributed ${catalogNo}`
      );

      const newItem: ExhibitItem = {
        id: catalogNo,
        catalogNo,
        year,
        month,
        ym: sub.target_ym,
        order: nextOrder,
        sha1: sub.id.slice(0, 10),
        originalName: `contrib-${sub.id.slice(0, 6)}${ext}`,
        origExt: ext,
        thumbPath: relPath,
        fullPath: relPath,
        fullExt: ext,
        width: 0,
        height: 0,
        animated: ext === '.gif',
        origBytes: buf.byteLength,
        thumbBytes: buf.byteLength,
        fullBytes: buf.byteLength,
        capturedAt: new Date(sub.created_at).toISOString().slice(0, 19).replace('T', ' '),
        sortTs: Math.floor(new Date(sub.created_at).getTime() / 1000),
        title: sub.title || `${catalogNo} 馆友投稿`,
        caption: sub.caption ? `${sub.caption}\n（馆友投递）` : '馆友投递入馆',
        material: '馆友征集电子图像',
        condition: '审核入馆，品相完好',
        seriesId: null,
        seriesOrder: null,
        eventIds: sub.event_id ? [sub.event_id] : [],
        isTreasure: false,
        aiDraft: null,
      };

      const nextItems = [...existingItems, newItem];
      const nextEvents = sub.event_id
        ? events.map((ev) =>
            ev.id === sub.event_id ? { ...ev, itemIds: Array.from(new Set([...ev.itemIds, catalogNo])) } : ev
          )
        : events;
      const nextMonths = months.map((m) =>
        m.key === sub.target_ym ? { ...m, count: nextItems.length } : m
      );

      await commitCuratedMonthToGitHub(
        ghToken,
        config,
        sub.target_ym,
        nextItems,
        nextMonths,
        nextEvents,
        await fetch('./data/series.json').then((r) => r.json()).catch(() => []),
        async (ym, updated) => {
          const curIdx = await fetch('./data/search-index.json').then((r) => r.json()).catch(() => []);
          const filtered = curIdx.filter((x: any) => x.ym !== ym);
          const added = updated.map((it) => ({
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

      await sb
        .from('submissions')
        .update({ status: 'approved', review_note: `已入馆编号 ${catalogNo}`, reviewed_at: new Date().toISOString() })
        .eq('id', sub.id);
      await sb.storage.from(config.supabase.bucket || 'pending-submissions').remove([sub.storage_path]);

      setQueue((q) => q.filter((x) => x.id !== sub.id));
      onApprovedHint(`已批准「${newItem.title}」入馆（${catalogNo}），已推入 GitHub 并清理暂存！`);
    } catch (err: any) {
      setStatusMsg(`批准失败：${err?.message || err}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (sub: SubmissionRecord) => {
    const note = window.prompt('填写退回原因（可留空）：', '内容与本馆收录范围暂不符') ?? '';
    setBusyId(sub.id);
    try {
      await sb
        .from('submissions')
        .update({ status: 'rejected', review_note: note, reviewed_at: new Date().toISOString() })
        .eq('id', sub.id);
      await sb.storage.from(config.supabase.bucket || 'pending-submissions').remove([sub.storage_path]);
      setQueue((q) => q.filter((x) => x.id !== sub.id));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="curate-box review-queue-box">
      <div className="review-head">
        <h3>
          <Inbox size={16} />
          馆外投稿审核队列（{isCurator ? `${queue.length} 件待审` : '需馆长登录'}）
        </h3>
        {isCurator && (
          <button type="button" className="btn-ghost compact" onClick={() => void refreshQueue()}>
            刷新队列
          </button>
        )}
      </div>

      {!isCurator ? (
        <form onSubmit={handleCuratorLogin} className="review-login-row">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="馆长邮箱" required />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="馆长密码" required />
          <button type="submit" className="btn-ghost compact">
            登录审核
          </button>
        </form>
      ) : queue.length === 0 ? (
        <p className="curate-box-desc">当前没有待审核的馆友投递。</p>
      ) : (
        <div className="review-list">
          {queue.map((sub) => (
            <div key={sub.id} className="review-item">
              <img src={getSubmissionPublicUrl(config, sub.storage_path)} alt={sub.title || sub.target_ym} />
              <div className="review-meta">
                <strong>{sub.title || `${sub.target_ym} 投递件`}</strong>
                <span className="tabular">
                  目标：{sub.target_ym} · 投稿人：{sub.user_email}
                </span>
                {sub.caption && <p>{sub.caption}</p>}
              </div>
              <div className="review-actions">
                <button
                  type="button"
                  className="btn-primary compact"
                  disabled={busyId === sub.id}
                  onClick={() => void handleApprove(sub)}
                >
                  <Check size={14} />
                  批准入馆
                </button>
                <button
                  type="button"
                  className="btn-ghost compact"
                  disabled={busyId === sub.id}
                  onClick={() => void handleReject(sub)}
                >
                  <X size={14} />
                  退回
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {statusMsg && <p className="curate-hint">{statusMsg}</p>}
    </section>
  );
};
