import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Eye,
  Github,
  KeyRound,
  LogOut,
  Shield,
  Sliders,
  Wrench,
  X,
} from 'lucide-react';
import type { MuseumConfig } from '../types';
import { CURATOR_EMAIL, getSupabase } from '../lib/supabase';
import { saveGhToken, verifyGhToken } from '../lib/githubApi';

export type ViewMode = 'curator' | 'visitor';

interface Props {
  config: MuseumConfig;
  curatorAuthed: boolean;
  curatorEmail: string | null;
  isLocalDev: boolean;
  viewMode: ViewMode;
  ghToken: string;
  ghUser: { login: string; canPush: boolean } | null;
  onChangeViewMode: (mode: ViewMode) => void;
  onGhTokenUpdated: (token: string, user: { login: string; canPush: boolean } | null) => void;
  onOpenCurate: () => void;
}

export const ViewModeDrawer: React.FC<Props> = ({
  config,
  curatorAuthed,
  curatorEmail,
  isLocalDev,
  viewMode,
  ghToken,
  ghUser,
  onChangeViewMode,
  onGhTokenUpdated,
  onOpenCurate,
}) => {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(CURATOR_EMAIL);
  const [password, setPassword] = useState('');
  const [authMsg, setAuthMsg] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [showTokenBox, setShowTokenBox] = useState(false);
  const [tokenDraft, setTokenDraft] = useState(ghToken);
  const [tokenMsg, setTokenMsg] = useState('');
  const [tokenBusy, setTokenBusy] = useState(false);

  const wrapRef = useRef<HTMLDivElement>(null);
  const sb = getSupabase(config);

  useEffect(() => {
    setTokenDraft(ghToken);
  }, [ghToken]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sb) {
      setAuthMsg('当前未配置 Supabase 鉴权。');
      return;
    }
    setAuthBusy(true);
    setAuthMsg('');
    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        setAuthMsg(`登录失败：${error.message}`);
      } else if (data.user?.email !== CURATOR_EMAIL) {
        setAuthMsg(`已登录 ${data.user?.email}，但非馆长邮箱（需 ${CURATOR_EMAIL}）。`);
      } else {
        setPassword('');
        setAuthMsg('馆长登录成功，已进入调试模式');
        onChangeViewMode('curator');
      }
    } catch (err: any) {
      setAuthMsg(`登录异常：${err?.message || err}`);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (sb) {
      await sb.auth.signOut();
    }
    onChangeViewMode('visitor');
    setOpen(false);
  };

  const handleVerifyToken = async () => {
    setTokenBusy(true);
    setTokenMsg('');
    saveGhToken(tokenDraft);
    if (!tokenDraft.trim()) {
      onGhTokenUpdated('', null);
      setTokenMsg('已清除浏览器保存的 GitHub Token。');
      setTokenBusy(false);
      return;
    }
    try {
      const u = await verifyGhToken(tokenDraft, config);
      onGhTokenUpdated(tokenDraft.trim(), u);
      setTokenMsg(
        u.canPush
          ? `已连接 @${u.login}（具备仓库写入权限）`
          : `已验证 @${u.login}，但无 ${config.repoName} 写入权限`
      );
    } catch (err: any) {
      onGhTokenUpdated(tokenDraft.trim(), null);
      setTokenMsg(String(err?.message || err));
    } finally {
      setTokenBusy(false);
    }
  };

  return (
    <div className="vm-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`header-tool-btn vm-trigger ${curatorAuthed && viewMode === 'curator' ? 'is-curator-active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={curatorAuthed ? '切换馆长/游客视角' : '馆长登录'}
        title={curatorAuthed ? '切换视角（馆长调试模式 / 游客预览）' : '馆长登录'}
      >
        {curatorAuthed ? (
          <>
            {viewMode === 'curator' ? <Wrench size={15} /> : <Eye size={15} />}
            <span className="tool-label">
              {viewMode === 'curator' ? '视角：馆长' : '视角：游客'}
            </span>
            <ChevronDown size={13} className={open ? 'vm-caret-open' : ''} />
          </>
        ) : (
          <>
            <Shield size={15} />
            <span className="tool-label">馆长</span>
          </>
        )}
      </button>

      {open && (
        <div className="vm-dropdown" role="menu">
          <div className="vm-dropdown-head">
            <span>{curatorAuthed ? '视角切换抽屉' : '馆长身份登录'}</span>
            <button
              type="button"
              className="icon-plain-btn"
              onClick={() => setOpen(false)}
              aria-label="关闭"
            >
              <X size={15} />
            </button>
          </div>

          {curatorAuthed ? (
            <>
              <div className="vm-identity">
                <Shield size={13} />
                <span>
                  {isLocalDev && !curatorEmail
                    ? '本地策展直连（自动馆长权限）'
                    : `已认证：${curatorEmail}`}
                </span>
              </div>

              <div className="vm-options" role="radiogroup" aria-label="视角选择">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={viewMode === 'curator'}
                  className={`vm-option-btn ${viewMode === 'curator' ? 'is-selected' : ''}`}
                  onClick={() => {
                    onChangeViewMode('curator');
                    setOpen(false);
                  }}
                >
                  <div className="vm-opt-left">
                    <Wrench size={15} />
                    <div>
                      <strong>馆长视角（调试模式）</strong>
                      <small>可设镇馆之宝、推荐、改注释与标签</small>
                    </div>
                  </div>
                  {viewMode === 'curator' && <Check size={15} className="vm-check" />}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={viewMode === 'visitor'}
                  className={`vm-option-btn ${viewMode === 'visitor' ? 'is-selected' : ''}`}
                  onClick={() => {
                    onChangeViewMode('visitor');
                    setOpen(false);
                  }}
                >
                  <div className="vm-opt-left">
                    <Eye size={15} />
                    <div>
                      <strong>游客视角（访客预览）</strong>
                      <small>隐藏全部编辑工具，预览访客所见</small>
                    </div>
                  </div>
                  {viewMode === 'visitor' && <Check size={15} className="vm-check" />}
                </button>
              </div>

              <div className="vm-divider" />

              <div className="vm-sync-status">
                <Github size={13} />
                <span>
                  {isLocalDev
                    ? '保存模式：直写本地仓库 JSON'
                    : ghUser?.canPush
                      ? `保存模式：GitHub 已连接 (@${ghUser.login})`
                      : '保存模式：仅浏览器暂存（需填 Token 同步全网）'}
                </span>
              </div>

              {!isLocalDev && (
                <button
                  type="button"
                  className="vm-action-link"
                  onClick={() => setShowTokenBox((v) => !v)}
                >
                  <KeyRound size={14} />
                  <span>{showTokenBox ? '收起 GitHub Token 设置' : '配置 GitHub 令牌 (PAT)'}</span>
                </button>
              )}

              {!isLocalDev && showTokenBox && (
                <div className="vm-token-box">
                  <input
                    type="password"
                    value={tokenDraft}
                    onChange={(e) => setTokenDraft(e.target.value)}
                    placeholder="ghp_... 或 github_pat_..."
                  />
                  <button
                    type="button"
                    className="btn-primary compact"
                    disabled={tokenBusy}
                    onClick={handleVerifyToken}
                  >
                    {tokenBusy ? '验证中...' : '保存并验证'}
                  </button>
                  {tokenMsg && <p className="vm-note">{tokenMsg}</p>}
                  <p className="vm-help">
                    仅存本机 localStorage，需勾选 <code>repo</code> 或目标仓库 <code>Contents: Read/Write</code>。
                  </p>
                </div>
              )}

              <div className="vm-footer-actions">
                <button
                  type="button"
                  className="btn-ghost compact"
                  onClick={() => {
                    onChangeViewMode('curator');
                    onOpenCurate();
                    setOpen(false);
                  }}
                >
                  <Sliders size={14} />
                  <span>进入策展台</span>
                </button>
                {curatorEmail && (
                  <button type="button" className="btn-ghost compact" onClick={handleLogout}>
                    <LogOut size={14} />
                    <span>退出</span>
                  </button>
                )}
              </div>
            </>
          ) : (
            <form className="vm-login-form" onSubmit={handleLogin}>
              <p className="vm-help">
                登录后可切换「馆长调试模式」与「游客预览视角」。如尚未注册，请先前往「馆外征集」用馆长邮箱注册密码。
              </p>
              <label>
                <span>馆长邮箱</span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={CURATOR_EMAIL}
                />
              </label>
              <label>
                <span>密码</span>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入馆长登录密码"
                />
              </label>
              {authMsg && <p className="vm-note">{authMsg}</p>}
              <button type="submit" className="btn-primary compact" disabled={authBusy}>
                {authBusy ? '登录中...' : '登录馆长账号'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
