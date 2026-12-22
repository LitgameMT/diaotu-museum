-- 弔图博物馆 · Supabase 投稿与馆长审核放行完整表结构

create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  user_email text not null default '',
  target_ym text not null,                 -- 例如 '2025-12'
  event_id text,                           -- 可选：补充到某个历史事件专题
  title text not null default '',
  caption text not null default '',
  storage_path text not null,              -- pending-submissions 桶内路径
  file_ext text not null default '.jpg',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text not null default '',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

alter table public.submissions enable row level security;

drop policy if exists "Users can insert own submissions" on public.submissions;
create policy "Users can insert own submissions"
  on public.submissions for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users and curator can view submissions" on public.submissions;
create policy "Users and curator can view submissions"
  on public.submissions for select
  to authenticated
  using (
    auth.uid() = user_id
    or status = 'approved'
    or (auth.jwt() ->> 'email') = '1335179168@qq.com'
  );

drop policy if exists "Curator can update submissions" on public.submissions;
create policy "Curator can update submissions"
  on public.submissions for update
  to authenticated
  using ((auth.jwt() ->> 'email') = '1335179168@qq.com')
  with check ((auth.jwt() ->> 'email') = '1335179168@qq.com');

drop policy if exists "Curator can delete submissions" on public.submissions;
create policy "Curator can delete submissions"
  on public.submissions for delete
  to authenticated
  using ((auth.jwt() ->> 'email') = '1335179168@qq.com');

-- Storage 桶：pending-submissions（公开读方便策展预览，仅登录用户可上传，仅馆长可删除）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pending-submissions',
  'pending-submissions',
  true,
  10485760,
  array['image/jpeg','image/png','image/webp','image/gif']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 10485760;

drop policy if exists "Public can read pending submissions" on storage.objects;
create policy "Public can read pending submissions"
  on storage.objects for select
  using (bucket_id = 'pending-submissions');

drop policy if exists "Authenticated can upload pending submissions" on storage.objects;
create policy "Authenticated can upload pending submissions"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'pending-submissions' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Curator can delete pending submissions" on storage.objects;
create policy "Curator can delete pending submissions"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'pending-submissions' and (auth.jwt() ->> 'email') = '1335179168@qq.com');
