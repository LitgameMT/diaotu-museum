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

async function putRepoFile(
  token: string,
  config: MuseumConfig,
  repoPath: string,
  content: string,
  commitMessage: string
): Promise<void> {
  const url = `https://api.github.com/repos/${config.repoOwner}/${config.repoName}/contents/${repoPath}`;
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };
  let sha: string | undefined;
  const getRes = await fetch(`${url}?ref=${encodeURIComponent(config.repoBranch)}`, { headers });
  if (getRes.ok) {
    const existing = await getRes.json();
    sha = existing.sha;
  }
  const body: Record<string, string> = {
    message: commitMessage,
    content: utf8ToBase64(content),
    branch: config.repoBranch,
  };
  if (sha) body.sha = sha;
  const putRes = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`提交 ${repoPath} 失败 (${putRes.status}): ${errText.slice(0, 200)}`);
  }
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
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
  };
  let sha: string | undefined;
  const getRes = await fetch(`${url}?ref=main`, { headers });
  if (getRes.ok) {
    const existing = await getRes.json();
    sha = existing.sha;
  }
  const body: Record<string, string> = { message: commitMessage, content: base64Content, branch: 'main' };
  if (sha) body.sha = sha;
  const putRes = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(body) });
  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`上传至 ${repoName}/${repoPath} 失败 (${putRes.status}): ${errText.slice(0, 180)}`);
  }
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
