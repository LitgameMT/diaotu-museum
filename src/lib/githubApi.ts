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

export async function commitExhibitPatchToGitHub(
  token: string,
  config: MuseumConfig,
  ym: string,
  items: ExhibitItem[],
  events: HistoricalEvent[],
  catalogNo: string,
  searchIndexBuilder: (ym: string, items: ExhibitItem[]) => Promise<unknown>
): Promise<void> {
  await putRepoFile(
    token,
    config,
    `public/data/items/${ym}.json`,
    JSON.stringify(items, null, 2),
    `curate(${catalogNo}): edit title, caption, or tags via debug mode`
  );
  await putRepoFile(
    token,
    config,
    'public/data/events.json',
    JSON.stringify(events, null, 2),
    `curate(${catalogNo}): sync event tags`
  );
  const newIndex = await searchIndexBuilder(ym, items);
  await putRepoFile(
    token,
    config,
    'public/data/search-index.json',
    JSON.stringify(newIndex, null, 2),
    `curate(${catalogNo}): rebuild search index`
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
  await putRepoFile(
    token,
    config,
    `public/data/items/${ym}.json`,
    JSON.stringify(items, null, 2),
    `curate(${catalogNo}): delete exhibit`
  );
  if (events) {
    await putRepoFile(
      token,
      config,
      'public/data/events.json',
      JSON.stringify(events, null, 2),
      `curate(${catalogNo}): remove deleted exhibit from events`
    );
  }
  if (series) {
    await putRepoFile(
      token,
      config,
      'public/data/series.json',
      JSON.stringify(series, null, 2),
      `curate(${catalogNo}): remove deleted exhibit from series`
    );
  }
  if (months) {
    await putRepoFile(
      token,
      config,
      'public/data/months.json',
      JSON.stringify(months, null, 2),
      `curate(${catalogNo}): update month counts after delete`
    );
  }
  if (nextConfig) {
    await putRepoFile(
      token,
      config,
      'public/data/config.json',
      JSON.stringify(nextConfig, null, 2),
      `curate(${catalogNo}): clear deleted exhibit from homepage picks`
    );
  }
  await putRepoFile(
    token,
    config,
    'public/data/search-index.json',
    JSON.stringify(searchIndex, null, 2),
    `curate(${catalogNo}): rebuild search index after delete`
  );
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
