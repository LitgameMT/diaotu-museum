import type { ExhibitItem, ExhibitSeries, HistoricalEvent, MonthMeta, MuseumConfig } from '../types';

const TOKEN_STORAGE_KEY = 'diaotu-curator-gh-token';

export function getSavedGhToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveGhToken(token: string): void {
  try {
    if (token.trim()) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {}
}

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export async function verifyGhToken(token: string, config: MuseumConfig): Promise<{ login: string; canPush: boolean }> {
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
  };
  const userRes = await fetch('https://api.github.com/user', { headers });
  if (!userRes.ok) {
    throw new Error(`Token 验证失败 (${userRes.status})`);
  }
  const user = await userRes.json();
  const repoRes = await fetch(`https://api.github.com/repos/${config.repoOwner}/${config.repoName}`, { headers });
  if (!repoRes.ok) {
    return { login: user.login, canPush: false };
  }
  const repo = await repoRes.json();
  return { login: user.login, canPush: Boolean(repo?.permissions?.push) };
}

const fileShaCache = new Map<string, string>();
const fileQueue = new Map<string, Promise<unknown>>();

function runSerialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = fileQueue.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  fileQueue.set(key, next);
  return next.finally(() => {
    if (fileQueue.get(key) === next) {
      fileQueue.delete(key);
    }
  });
}

async function fetchLatestSha(
  url: string,
  ref: string,
  headers: Record<string, string>
): Promise<string | undefined> {
  const sep = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${sep}ref=${encodeURIComponent(ref)}&_ts=${Date.now()}`, {
    headers,
    cache: 'no-store',
  });
  if (!res.ok) return undefined;
  const existing = await res.json();
  return typeof existing?.sha === 'string' ? existing.sha : undefined;
}

async function putRepoFile(
  token: string,
  config: MuseumConfig,
  repoPath: string,
  content: string,
  commitMessage: string
): Promise<void> {
  const url = `https://api.github.com/repos/${config.repoOwner}/${config.repoName}/contents/${repoPath}`;
  const cacheKey = `${config.repoOwner}/${config.repoName}@${config.repoBranch}:${repoPath}`;
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  return runSerialized(cacheKey, async () => {
    const encoded = utf8ToBase64(content);
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      // 首次可优先复用刚提交成功返回的最新 sha；若无或重试(409)则强制 no-store 重拉远端 sha
      let sha = attempt === 0 ? fileShaCache.get(cacheKey) : undefined;
      if (!sha) {
        sha = await fetchLatestSha(url, config.repoBranch, headers);
      }
      const body: Record<string, string> = {
        message: commitMessage,
        content: encoded,
        branch: config.repoBranch,
      };
      if (sha) body.sha = sha;
      const putRes = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (putRes.ok) {
        try {
          const data = await putRes.json();
          const newSha = data?.content?.sha;
          if (typeof newSha === 'string') {
            fileShaCache.set(cacheKey, newSha);
          }
        } catch {}
        return;
      }
      const errText = await putRes.text();
      lastErr = `提交 ${repoPath} 失败 (${putRes.status}): ${errText.slice(0, 220)}`;
      if (putRes.status === 409 || putRes.status === 422) {
        fileShaCache.delete(cacheKey);
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      throw new Error(lastErr);
    }
    throw new Error(lastErr || `提交 ${repoPath} 失败 (409 重试耗尽)`);
  });
}

export async function putBinaryAssetToYearRepo(
  token: string,
  owner: string,
  year: number,
  repoPath: string,
  base64Content: string,
  commitMessage: string
): Promise<void> {
  const repoName = `diaotu-assets-${year}`;
  const url = `https://api.github.com/repos/${owner}/${repoName}/contents/${repoPath}`;
  const cacheKey = `${owner}/${repoName}@main:${repoPath}`;
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };
  return runSerialized(cacheKey, async () => {
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      let sha = attempt === 0 ? fileShaCache.get(cacheKey) : undefined;
      if (!sha) {
        sha = await fetchLatestSha(url, 'main', headers);
      }
      const body: Record<string, string> = { message: commitMessage, content: base64Content, branch: 'main' };
      if (sha) body.sha = sha;
      const putRes = await fetch(url, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (putRes.ok) {
        try {
          const data = await putRes.json();
          if (typeof data?.content?.sha === 'string') {
            fileShaCache.set(cacheKey, data.content.sha);
          }
        } catch {}
        return;
      }
      const errText = await putRes.text();
      lastErr = `上传至 ${repoName}/${repoPath} 失败 (${putRes.status}): ${errText.slice(0, 180)}`;
      if (putRes.status === 409 || putRes.status === 422) {
        fileShaCache.delete(cacheKey);
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      throw new Error(lastErr);
    }
    throw new Error(lastErr || `上传至 ${repoName}/${repoPath} 失败`);
  });
}

export async function commitConfigToGitHub(
  token: string,
  config: MuseumConfig,
  commitMessage = 'curate: update featured treasures and daily recommendation'
): Promise<void> {
  await putRepoFile(
    token,
    config,
    'public/data/config.json',
    JSON.stringify(config, null, 2),
    commitMessage
  );
}

export async function commitEventsToGitHub(
  token: string,
  config: MuseumConfig,
  events: HistoricalEvent[],
  commitMessage = 'curate: update topic taxonomy'
): Promise<void> {
  await putRepoFile(
    token,
    config,
    'public/data/events.json',
    JSON.stringify(events, null, 2),
    commitMessage
  );
}

/**
 * Git Data API 原子多文件单次提交：
 * 将多个 JSON 文件打包进 1 个 Git Commit（只触发 1 次 GitHub Pages 部署，速度提升 3 倍以上！）。
 * 若遭遇并发冲突 (409/422) 自动重试；若极端情况不支持则回退为串行 putRepoFile。
 */
export async function commitFilesAtomicToGitHub(
  token: string,
  config: MuseumConfig,
  files: { path: string; content: string }[],
  commitMessage: string
): Promise<void> {
  if (files.length === 0) return;
  const apiBase = `https://api.github.com/repos/${config.repoOwner}/${config.repoName}`;
  const branchRef = `heads/${config.repoBranch}`;
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };

  return runSerialized(`${config.repoOwner}/${config.repoName}@${config.repoBranch}:__atomic__`, async () => {
    try {
      // 并行创建所有 blob（只上传一次，409 重试时可直接复用！）
      const blobShas = await Promise.all(
        files.map(async (f) => {
          const r = await fetch(`${apiBase}/git/blobs`, {
            method: 'POST',
            headers,
            cache: 'no-store',
            body: JSON.stringify({
              content: utf8ToBase64(f.content),
              encoding: 'base64',
            }),
          });
          if (!r.ok) {
            throw new Error(`blob ${f.path} 失败 (${r.status})`);
          }
          const d = await r.json();
          return { path: f.path, sha: d.sha as string };
        })
      );

      let lastErr = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        const refRes = await fetch(`${apiBase}/git/ref/${branchRef}?_ts=${Date.now()}`, {
          headers,
          cache: 'no-store',
        });
        if (!refRes.ok) throw new Error(`读取分支 HEAD 失败 (${refRes.status})`);
        const refData = await refRes.json();
        const baseCommitSha = refData.object.sha as string;

        const commitRes = await fetch(`${apiBase}/git/commits/${baseCommitSha}?_ts=${Date.now()}`, {
          headers,
          cache: 'no-store',
        });
        if (!commitRes.ok) throw new Error(`读取基准 commit 失败 (${commitRes.status})`);
        const commitData = await commitRes.json();
        const baseTreeSha = commitData.tree.sha as string;

        const treeRes = await fetch(`${apiBase}/git/trees`, {
          method: 'POST',
          headers,
          cache: 'no-store',
          body: JSON.stringify({
            base_tree: baseTreeSha,
            tree: blobShas.map((b) => ({
              path: b.path,
              mode: '100644',
              type: 'blob',
              sha: b.sha,
            })),
          }),
        });
        if (!treeRes.ok) throw new Error(`构建 tree 失败 (${treeRes.status})`);
        const treeData = await treeRes.json();

        const newCommitRes = await fetch(`${apiBase}/git/commits`, {
          method: 'POST',
          headers,
          cache: 'no-store',
          body: JSON.stringify({
            message: commitMessage,
            tree: treeData.sha,
            parents: [baseCommitSha],
          }),
        });
        if (!newCommitRes.ok) throw new Error(`创建 commit 失败 (${newCommitRes.status})`);
        const newCommitData = await newCommitRes.json();

        const patchRes = await fetch(`${apiBase}/git/refs/${branchRef}`, {
          method: 'PATCH',
          headers,
          cache: 'no-store',
          body: JSON.stringify({ sha: newCommitData.sha, force: false }),
        });
        if (patchRes.ok) {
          // 同步清理单文件 SHA 缓存，避免混用时拿到旧 SHA
          for (const f of files) {
            fileShaCache.delete(`${config.repoOwner}/${config.repoName}@${config.repoBranch}:${f.path}`);
          }
          return;
        }
        lastErr = `更新分支指针失败 (${patchRes.status})`;
        if (patchRes.status === 422 || patchRes.status === 409) {
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
          continue;
        }
        throw new Error(lastErr);
      }
      throw new Error(lastErr || '原子提交冲突重试耗尽');
    } catch (atomicErr) {
      // 兜底回退到逐文件安全提交
      console.warn('[githubApi] atomic commit fallback:', atomicErr);
      for (const f of files) {
        await putRepoFile(token, config, f.path, f.content, commitMessage);
      }
    }
  });
}

export async function commitExhibitPatchToGitHub(
  token: string,
  config: MuseumConfig,
  ym: string,
  items: ExhibitItem[],
  events: HistoricalEvent[],
  catalogNo: string,
  searchIndexBuilder: (ym: string, items: ExhibitItem[]) => Promise<unknown>
): Promise<void> {
  const newIndex = await searchIndexBuilder(ym, items);
  await commitFilesAtomicToGitHub(
    token,
    config,
    [
      { path: `public/data/items/${ym}.json`, content: JSON.stringify(items, null, 2) },
      { path: 'public/data/events.json', content: JSON.stringify(events, null, 2) },
      { path: 'public/data/search-index.json', content: JSON.stringify(newIndex) },
    ],
    `curate(${catalogNo}): edit metadata, tags, or keywords`
  );
}

export async function deleteExhibitFromGitHub(
  token: string,
  config: MuseumConfig,
  payload: {
    ym: string;
    catalogNo: string;
    items: ExhibitItem[];
    events?: HistoricalEvent[];
    series?: ExhibitSeries[];
    months?: MonthMeta[];
    nextConfig?: MuseumConfig;
    searchIndex: unknown;
  }
): Promise<void> {
  const { ym, catalogNo, items, events, series, months, nextConfig, searchIndex } = payload;
  const files: { path: string; content: string }[] = [
    { path: `public/data/items/${ym}.json`, content: JSON.stringify(items, null, 2) },
  ];
  if (events) files.push({ path: 'public/data/events.json', content: JSON.stringify(events, null, 2) });
  if (series) files.push({ path: 'public/data/series.json', content: JSON.stringify(series, null, 2) });
  if (months) files.push({ path: 'public/data/months.json', content: JSON.stringify(months, null, 2) });
  if (nextConfig) files.push({ path: 'public/data/config.json', content: JSON.stringify(nextConfig, null, 2) });
  files.push({ path: 'public/data/search-index.json', content: JSON.stringify(searchIndex) });
  await commitFilesAtomicToGitHub(token, config, files, `curate(${catalogNo}): delete exhibit`);
}

export async function commitCuratedMonthToGitHub(
  token: string,
  config: MuseumConfig,
  ym: string,
  items: ExhibitItem[],
  months: MonthMeta[],
  events: HistoricalEvent[],
  series: ExhibitSeries[],
  searchIndexBuilder: (ym: string, items: ExhibitItem[]) => Promise<unknown>
): Promise<void> {
  await putRepoFile(
    token,
    config,
    `public/data/items/${ym}.json`,
    JSON.stringify(items, null, 2),
    `curate(${ym}): update annotations and series`
  );
  await putRepoFile(
    token,
    config,
    `public/data/events.json`,
    JSON.stringify(events, null, 2),
    `curate(${ym}): sync historical events`
  );
  await putRepoFile(
    token,
    config,
    `public/data/series.json`,
    JSON.stringify(series, null, 2),
    `curate(${ym}): sync exhibit series`
  );
  await putRepoFile(
    token,
    config,
    `public/data/months.json`,
    JSON.stringify(months, null, 2),
    `curate(${ym}): sync month metadata`
  );
  const newIndex = await searchIndexBuilder(ym, items);
  await putRepoFile(
    token,
    config,
    `public/data/search-index.json`,
    JSON.stringify(newIndex, null, 2),
    `curate(${ym}): rebuild search index`
  );
}
