-- 弔图博物馆 · 预留 Supabase 表结构（未来启用「注册用户投稿 → 馆长审核放行」时直接执行）
-- 注：全量馆藏图片仍走按年拆分的 GitHub 图库仓库（方案 C），Supabase 仅用于暂存待审投稿与用户登录。

create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  target_ym text not null,                 -- 例如 '2025-12'
  event_id text,                           -- 可选：补充到某个历史事件专题
  title text not null default '',
  caption text not null default '',
  storage_path text not null,              -- pending-submissions 桶内暂存路径
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text not null default '',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.submissions enable row level security;

-- 登录用户可提交投稿 & 查看自己的投稿
create policy "Users can insert own submissions"
  on public.submissions for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "Users can view own submissions"
  on public.submissions for select
  to authenticated
  using (auth.uid() = user_id or status = 'approved');

-- Storage 桶建议：创建私有/半公开桶 'pending-submissions'，批准入馆后搬入年度 GitHub 图库并删除暂存文件。
