import React, { useEffect, useState } from 'react';
import { CheckCircle2, Clock, LogIn, LogOut, UploadCloud, XCircle } from 'lucide-react';
import type { HistoricalEvent, MonthMeta, MuseumConfig } from '../types';
import { getSubmissionPublicUrl, getSupabase, type SubmissionRecord } from '../lib/supabase';
import { SealStamp } from '../components/MuseumIcons';

interface Props {
  config: MuseumConfig;
  months: MonthMeta[];
  events: HistoricalEvent[];
}

export const ContributePage: React.FC<Props> = ({ config, months, events }) => {
  const sb = getSupabase(config);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMsg, setAuthMsg] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [targetYm, setTargetYm] = useState(months[months.length - 1]?.key || '2025-12');
  const [eventId, setEventId] = useState('');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState('');
  const [myList, setMyList] = useState<SubmissionRecord[]>([]);

  useEffect(() => {
    if (!sb) return;
    sb.auth.getUser().then(({ data }) => {
      setUserEmail(data.user?.email || null);
      setUserId(data.user?.id || null);
    });
    const { data: sub } = sb.auth.onAuthStateChange((_ev, session) => {
      setUserEmail(session?.user?.email || null);
      setUserId(session?.user?.id || null);
    });
    return () => sub.subscription.unsubscribe();
  }, [sb]);

  const loadMine = async (uid: string) => {
    if (!sb) return;
    const { data } = await sb
      .from('submissions')
      .select('*')
      .eq('user_id', uid)
      .order('created_at', { ascending: false })
      .limit(30);
    setMyList((data as SubmissionRecord[]) || []);
  };

  useEffect(() => {
    if (userId) void loadMine(userId);
    else setMyList([]);
  }, [userId]);

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sb) return;
    setAuthBusy(true);
    setAuthMsg('');
    try {
      if (authMode === 'signup') {
        const redirectUrl = `${window.location.origin}${window.location.pathname}`;
        const { data, error } = await sb.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: redirectUrl },
        });
        if (error) throw error;
        if (data.session) {
          setAuthMsg('注册并登录成功，欢迎投递史料！');
        } else {
          setAuthMsg('注册申请已提交！请前往邮箱查收验证邮件后登录。');
        }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
        setAuthMsg('登录成功。');
      }
      setPassword('');
    } catch (err: any) {
      setAuthMsg(String(err?.message || err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (!sb) return;
    await sb.auth.signOut();
    setAuthMsg('已退出登录。');
  };

  const handlePickFile = (f: File | null) => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (!f) {
      setFile(null);
      setPreviewUrl('');
      return;
    }
    if (f.size > 10 * 1024 * 1024) {
      setSubmitMsg('单张图片需小于 10 MB。');
      return;
    }
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    setSubmitMsg('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sb || !userId || !userEmail) {
      setSubmitMsg('请先注册或登录账号后再投递。');
      return;
    }
    if (!file) {
      setSubmitMsg('请选择要投递的梗图或动图。');
      return;
    }
    setSubmitting(true);
    setSubmitMsg('');
    try {
      const extMatch = file.name.match(/\.[a-zA-Z0-9]+$/);
      const ext = (extMatch ? extMatch[0] : '.jpg').toLowerCase();
      const safeName = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
      const bucket = config.supabase.bucket || 'pending-submissions';

      const { error: upErr } = await sb.storage.from(bucket).upload(safeName, file, {
        contentType: file.type || 'image/jpeg',
        upsert: false,
      });
      if (upErr) throw upErr;

      const { error: dbErr } = await sb.from('submissions').insert({
        user_id: userId,
        user_email: userEmail,
        target_ym: targetYm,
        event_id: eventId || null,
        title: title.trim(),
        caption: caption.trim(),
        storage_path: safeName,
        file_ext: ext,
        status: 'pending',
      });
      if (dbErr) throw dbErr;

      setSubmitMsg('投递成功！已进入待审队列，馆长核验放行后即可正式入馆陈列。');
      setTitle('');
      setCaption('');
      handlePickFile(null);
      await loadMine(userId);
    } catch (err: any) {
      setSubmitMsg(`投递失败：${err?.message || err}`);
    } finally {
      setSubmitting(false);
    }
  };

  if (!sb) {
    return (
      <main className="container hall-main">
        <div className="empty-hall-banner">
          <SealStamp text="征" size={44} />
          <div>
            <strong>馆外征集通道尚未开启</strong>
            <p>配置 Supabase 项目并在 config.json 中启用后，注册访客即可投递新梗图待馆长审核。</p>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="container hall-main">
      <div className="hall-header">
        <div className="hall-title-group">
          <SealStamp text="征" size={38} />
          <div>
            <h1>馆外征集</h1>
            <p className="hall-subtitle">
              如果你手中存有失落的时代切片，可在此注册账号投递；馆长白玖审阅放行后正式入馆编目。
            </p>
          </div>
        </div>
      </div>

      <div className="contribute-layout">
        {/* 左侧：账户认证 */}
        <section className="curate-box">
          <h3>
            <LogIn size={16} />
            征集人通行证
          </h3>
          {userEmail ? (
            <div className="auth-signed-in">
              <p>
                当前登录：<strong>{userEmail}</strong>
              </p>
              <p className="curate-box-desc">你投递的每一张图片都会先进入暂存库，等待馆长审校放行。</p>
              <button type="button" className="btn-ghost compact" onClick={handleSignOut}>
                <LogOut size={14} />
                退出登录
              </button>
            </div>
          ) : (
            <form onSubmit={handleAuth} className="auth-form">
              <div className="segmented-toggle" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'signin'}
                  className={authMode === 'signin' ? 'active' : ''}
                  onClick={() => setAuthMode('signin')}
                >
                  登录
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'signup'}
                  className={authMode === 'signup' ? 'active' : ''}
                  onClick={() => setAuthMode('signup')}
                >
                  注册新账号
                </button>
              </div>
              <label>
                <span>电子邮箱</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="your@email.com"
                />
              </label>
              <label>
                <span>密码（至少 6 位）</span>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入密码"
                />
              </label>
              <button type="submit" className="btn-primary compact" disabled={authBusy}>
                {authBusy ? '处理中...' : authMode === 'signin' ? '登录通行证' : '注册账号'}
              </button>
            </form>
          )}
          {authMsg && <p className="curate-hint">{authMsg}</p>}
        </section>

        {/* 右侧：投递表单 */}
        <section className="curate-box">
          <h3>
            <UploadCloud size={16} />
            投递电子文物
          </h3>
          <form onSubmit={handleSubmit} className="contribute-form">
            <div className="contribute-row-2">
              <label>
                <span>归属年月展馆</span>
                <input
                  list="ym-options"
                  value={targetYm}
                  onChange={(e) => setTargetYm(e.target.value)}
                  placeholder="例如 2025-12"
                  required
                  pattern="\d{4}-\d{2}"
                />
                <datalist id="ym-options">
                  {months.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                <span>补充至历史事件（可选）</span>
                <select value={eventId} onChange={(e) => setEventId(e.target.value)}>
                  <option value="">不限定事件（仅按年月归档）</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label>
              <span>展品暂拟标题（可选）</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="简短概括这张梗图"
              />
            </label>

            <label>
              <span>历史注记 / 出处说明</span>
              <textarea
                rows={4}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="说明它出自哪个事件、当时为什么爆火，帮助馆长考据与后来者理解..."
              />
            </label>

            <label className="upload-dropzone">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={(e) => handlePickFile(e.target.files?.[0] || null)}
              />
              {previewUrl ? (
                <img src={previewUrl} alt="待投递预览" className="upload-preview-img" />
              ) : (
                <span>点击选择图片（JPG / PNG / WebP / GIF，≤10 MB）</span>
              )}
            </label>

            <button type="submit" className="btn-primary" disabled={submitting || !userId}>
              {submitting ? '正在投递至暂存库...' : '提交馆长审核'}
            </button>
            {submitMsg && <p className="curate-notice">{submitMsg}</p>}
          </form>
        </section>
      </div>

      {/* 我的投递记录 */}
      {userId && (
        <section className="home-section">
          <div className="section-head">
            <h2>我的投递记录</h2>
            <p className="section-desc">共 {myList.length} 条记录</p>
          </div>
          {myList.length === 0 ? (
            <p className="search-empty">还没有投递过史料，欢迎从上方提交第一张。</p>
          ) : (
            <div className="submission-grid">
              {myList.map((s) => (
                <div key={s.id} className="submission-card">
                  <img src={getSubmissionPublicUrl(config, s.storage_path)} alt={s.title || s.target_ym} />
                  <div className="submission-body">
                    <div className="submission-top">
                      <strong>{s.title || `${s.target_ym} 投递件`}</strong>
                      <span className={`sub-status status-${s.status}`}>
                        {s.status === 'pending' && <><Clock size={13} /> 待审</>}
                        {s.status === 'approved' && <><CheckCircle2 size={13} /> 已入馆</>}
                        {s.status === 'rejected' && <><XCircle size={13} /> 未通过</>}
                      </span>
                    </div>
                    <p className="curate-box-desc tabular">目标展馆：{s.target_ym}</p>
                    {s.caption && <p className="submission-caption">{s.caption}</p>}
                    {s.review_note && <p className="submission-note">馆长批注：{s.review_note}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </main>
  );
};
