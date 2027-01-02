import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const PROJECT_ROOT = path.resolve(__dirname);
const DATA_DIR = path.join(PROJECT_ROOT, 'public', 'data');
const ITEMS_DIR = path.join(DATA_DIR, 'items');
const ASSETS_PARENT = path.dirname(PROJECT_ROOT); // G:\workai\diaotu
const ARCHIVE_ROOT = 'E:\\弔图博物馆';
const PYTHON_EXE =
  fs.existsSync('F:\\AppData\\workbuddy\\.workbuddy\\binaries\\python\\envs\\default\\Scripts\\python.exe')
    ? 'F:\\AppData\\workbuddy\\.workbuddy\\binaries\\python\\envs\\default\\Scripts\\python.exe'
    : 'python';

const MIME: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8',
};

function readJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf-8');
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: any, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload, null, 2));
}

function rebuildSearchIndex() {
  const monthsPath = path.join(DATA_DIR, 'months.json');
  if (!fs.existsSync(monthsPath)) return;
  const months = JSON.parse(fs.readFileSync(monthsPath, 'utf-8'));
  const searchIndex: any[] = [];
  for (const m of months) {
    const mp = path.join(ITEMS_DIR, `${m.key}.json`);
    if (!fs.existsSync(mp)) continue;
    const items = JSON.parse(fs.readFileSync(mp, 'utf-8'));
    for (const it of items) {
      searchIndex.push({
        id: it.id,
        catalogNo: it.catalogNo,
        ym: it.ym,
        title: it.title || '',
        caption: it.caption || '',
        eventIds: it.eventIds || [],
        ...(Array.isArray(it.keywords) && it.keywords.length > 0 ? { keywords: it.keywords } : {}),
        seriesId: it.seriesId || null,
        thumbPath: it.thumbPath,
        year: it.year,
        month: it.month,
        animated: Boolean(it.animated),
        isTreasure: Boolean(it.isTreasure),
      });
    }
  }
  fs.writeFileSync(path.join(DATA_DIR, 'search-index.json'), JSON.stringify(searchIndex, null, 2), 'utf-8');
}

function localMuseumPlugin(): Plugin {
  return {
    name: 'diaotu-local-museum',
    configureServer(server) {
      // 1) 零拷贝静态映射按年拆分的本地图库仓库: /local-assets/{year}/...
      server.middlewares.use('/local-assets', (req, res, next) => {
        const cleanUrl = decodeURIComponent((req.url || '').split('?')[0]);
        const parts = cleanUrl.replace(/^\/+/, '').split('/');
        const year = parts.shift();
        if (!year || !/^\d{4}$/.test(year)) return next();
        const filePath = path.resolve(ASSETS_PARENT, `diaotu-assets-${year}`, ...parts);
        const expectedRoot = path.resolve(ASSETS_PARENT, `diaotu-assets-${year}`);
        if (!filePath.startsWith(expectedRoot) || !fs.existsSync(filePath)) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(filePath).pipe(res);
      });

      // 2) 本地策展台 API: /__curate/...
      server.middlewares.use('/__curate', async (req, res, next) => {
        const urlPath = (req.url || '').split('?')[0];
        if (req.method === 'GET' && urlPath === '/status') {
          let archiveFolders: string[] = [];
          try {
            if (fs.existsSync(ARCHIVE_ROOT)) {
              archiveFolders = fs
                .readdirSync(ARCHIVE_ROOT, { withFileTypes: true })
                .filter((d) => d.isDirectory())
                .map((d) => d.name)
                .sort();
            }
          } catch {}
          return sendJson(res, 200, {
            available: true,
            mode: 'local',
            archiveRoot: ARCHIVE_ROOT,
            archiveExists: fs.existsSync(ARCHIVE_ROOT),
            archiveFolders,
            pythonExe: PYTHON_EXE,
          });
        }

        if (req.method === 'POST' && urlPath === '/flush-patches') {
          try {
            const body = await readJsonBody(req);
            const patches: any[] = Array.isArray(body.patches) ? body.patches : [];
            const seriesOps: any[] = Array.isArray(body.seriesOps) ? body.seriesOps : [];
            if (patches.length === 0 && seriesOps.length === 0) {
              return sendJson(res, 200, { ok: true, applied: 0 });
            }
            const byYm = new Map<string, any[]>();
            for (const p of patches) {
              if (!p?.ym || !/^\d{4}-\d{2}$/.test(p.ym) || !p?.itemId) continue;
              const arr = byYm.get(p.ym) || [];
              arr.push(p);
              byYm.set(p.ym, arr);
            }
            const srByYm = new Map<string, any[]>();
            for (const op of seriesOps) {
              if (!op?.ym || !/^\d{4}-\d{2}$/.test(op.ym)) continue;
              const arr = srByYm.get(op.ym) || [];
              arr.push(op);
              srByYm.set(op.ym, arr);
            }
            const allYms = new Set<string>([...byYm.keys(), ...srByYm.keys()]);
            const evPath = path.join(DATA_DIR, 'events.json');
            const srPath = path.join(DATA_DIR, 'series.json');
            const events = fs.existsSync(evPath) ? JSON.parse(fs.readFileSync(evPath, 'utf-8')) : [];
            let seriesList: any[] = fs.existsSync(srPath) ? JSON.parse(fs.readFileSync(srPath, 'utf-8')) : [];
            let applied = 0;
            for (const ym of allYms) {
              const mp = path.join(ITEMS_DIR, `${ym}.json`);
              if (!fs.existsSync(mp)) continue;
              let items: any[] = JSON.parse(fs.readFileSync(mp, 'utf-8'));
              let changed = false;
              const plist = byYm.get(ym) || [];
              if (plist.length > 0) {
                const pmap = new Map(plist.map((x) => [x.itemId, x]));
                for (const it of items) {
                  const p = pmap.get(it.id);
                  if (!p) continue;
                  if (typeof p.title === 'string') it.title = p.title;
                  if (typeof p.caption === 'string') it.caption = p.caption;
                  if (typeof p.isTreasure === 'boolean') it.isTreasure = p.isTreasure;
                  if (Array.isArray(p.eventIds)) it.eventIds = p.eventIds;
                  if (Array.isArray(p.keywords)) it.keywords = p.keywords;
                  changed = true;
                  applied++;
                }
                for (const p of plist) {
                  const eids = Array.isArray(p.eventIds) ? p.eventIds : [];
                  for (const ev of events) {
                    const should = eids.includes(ev.id);
                    const has = Array.isArray(ev.itemIds) && ev.itemIds.includes(p.itemId);
                    if (should && !has) ev.itemIds = Array.from(new Set([...(ev.itemIds || []), p.itemId])).sort();
                    if (!should && has) ev.itemIds = ev.itemIds.filter((x: string) => x !== p.itemId);
                  }
                }
              }
              const sops = srByYm.get(ym) || [];
              for (const op of sops) {
                const validIdSet = new Set(items.map((x: any) => x.id));
                const cleanOrderedIds = Array.from(
                  new Set((Array.isArray(op.orderedIds) ? op.orderedIds : []).filter((id: string) => validIdSet.has(id)))
                ) as string[];
                const dissolve = Boolean(op.dissolve) || cleanOrderedIds.length < 2;
                const existingSid: string | null = op.existingSeriesId || null;
                const targetSid: string | null = dissolve ? null : (op.targetSid || existingSid);
                const selectedSet = new Set(cleanOrderedIds);
                const affectedOtherSids = new Set<string>();
                for (const it of items) {
                  if (!it.seriesId) continue;
                  if (existingSid && it.seriesId === existingSid && !selectedSet.has(it.id)) {
                    affectedOtherSids.add(it.seriesId);
                  }
                  if (it.seriesId !== targetSid && selectedSet.has(it.id)) {
                    affectedOtherSids.add(it.seriesId);
                  }
                }
                if (dissolve && existingSid) affectedOtherSids.add(existingSid);
                const orderPosMap = new Map(cleanOrderedIds.map((id, i) => [id, i + 1]));
                items = items.map((it: any) => {
                  if (!dissolve && targetSid && orderPosMap.has(it.id)) {
                    return { ...it, seriesId: targetSid, seriesOrder: orderPosMap.get(it.id) };
                  }
                  if (existingSid && it.seriesId === existingSid) {
                    return { ...it, seriesId: null, seriesOrder: null };
                  }
                  return it;
                });
                const orphanSids = new Set<string>();
                const nextSeries: any[] = [];
                let foundExisting = false;
                for (const s of seriesList) {
                  if (!dissolve && targetSid && s.id === targetSid) {
                    foundExisting = true;
                    nextSeries.push({ ...s, title: op.title || '', caption: op.caption || '', ym, itemIds: cleanOrderedIds });
                    continue;
                  }
                  if (dissolve && existingSid && s.id === existingSid) continue;
                  if (affectedOtherSids.has(s.id)) {
                    const remain = (s.itemIds || []).filter((id: string) => !selectedSet.has(id) && validIdSet.has(id));
                    if (remain.length < 2) {
                      orphanSids.add(s.id);
                      continue;
                    }
                    nextSeries.push({ ...s, itemIds: remain });
                    continue;
                  }
                  nextSeries.push(s);
                }
                if (!dissolve && targetSid && !foundExisting) {
                  const unionEvents = Array.from(
                    new Set(items.filter((it: any) => selectedSet.has(it.id)).flatMap((it: any) => it.eventIds || []))
                  );
                  nextSeries.push({ id: targetSid, title: op.title || '', caption: op.caption || '', ym, itemIds: cleanOrderedIds, eventIds: unionEvents });
                }
                if (orphanSids.size > 0) {
                  items = items.map((it: any) => (it.seriesId && orphanSids.has(it.seriesId) ? { ...it, seriesId: null, seriesOrder: null } : it));
                }
                seriesList = nextSeries;
                changed = true;
                applied++;
              }
              if (changed) {
                fs.writeFileSync(mp, JSON.stringify(items, null, 2), 'utf-8');
              }
            }
            if (applied > 0) {
              if (patches.length > 0 && events.length > 0) {
                fs.writeFileSync(evPath, JSON.stringify(events, null, 2), 'utf-8');
              }
              if (seriesOps.length > 0) {
                fs.writeFileSync(srPath, JSON.stringify(seriesList, null, 2), 'utf-8');
              }
              rebuildSearchIndex();
            }
            return sendJson(res, 200, { ok: true, applied });
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/save-month') {
          try {
            const body = await readJsonBody(req);
            const { ym, items } = body;
            if (!ym || !/^\d{4}-\d{2}$/.test(ym) || !Array.isArray(items)) {
              return sendJson(res, 400, { error: 'Invalid ym or items' });
            }
            fs.mkdirSync(ITEMS_DIR, { recursive: true });
            fs.writeFileSync(path.join(ITEMS_DIR, `${ym}.json`), JSON.stringify(items, null, 2), 'utf-8');
            rebuildSearchIndex();
            return sendJson(res, 200, { ok: true, ym, count: items.length });
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/delete-item') {
          try {
            const body = await readJsonBody(req);
            const { ym, itemId } = body;
            if (!ym || !/^\d{4}-\d{2}$/.test(ym) || !itemId || typeof itemId !== 'string') {
              return sendJson(res, 400, { error: 'Invalid ym or itemId' });
            }
            const mp = path.join(ITEMS_DIR, `${ym}.json`);
            if (!fs.existsSync(mp)) {
              return sendJson(res, 404, { error: `Month file not found: ${ym}` });
            }
            const items = JSON.parse(fs.readFileSync(mp, 'utf-8'));
            const nextItems = items.filter((it: any) => it.id !== itemId);
            if (nextItems.length === items.length) {
              return sendJson(res, 404, { error: `Item not found: ${itemId}` });
            }
            fs.writeFileSync(mp, JSON.stringify(nextItems, null, 2), 'utf-8');

            const evPath = path.join(DATA_DIR, 'events.json');
            if (fs.existsSync(evPath)) {
              const events = JSON.parse(fs.readFileSync(evPath, 'utf-8'));
              const nextEvents = events.map((ev: any) => {
                if (!Array.isArray(ev.itemIds) || !ev.itemIds.includes(itemId)) return ev;
                const filtered = ev.itemIds.filter((id: string) => id !== itemId);
                return {
                  ...ev,
                  itemIds: filtered,
                  coverId: ev.coverId === itemId ? (filtered[0] || '') : ev.coverId,
                };
              });
              fs.writeFileSync(evPath, JSON.stringify(nextEvents, null, 2), 'utf-8');
            }

            const srPath = path.join(DATA_DIR, 'series.json');
            if (fs.existsSync(srPath)) {
              const series = JSON.parse(fs.readFileSync(srPath, 'utf-8'));
              const nextSeries = series
                .map((s: any) =>
                  Array.isArray(s.itemIds) && s.itemIds.includes(itemId)
                    ? { ...s, itemIds: s.itemIds.filter((id: string) => id !== itemId) }
                    : s
                )
                .filter((s: any) => !Array.isArray(s.itemIds) || s.itemIds.length > 0);
              fs.writeFileSync(srPath, JSON.stringify(nextSeries, null, 2), 'utf-8');
            }

            const moPath = path.join(DATA_DIR, 'months.json');
            if (fs.existsSync(moPath)) {
              const months = JSON.parse(fs.readFileSync(moPath, 'utf-8'));
              const animatedCount = nextItems.filter((it: any) => Boolean(it.animated)).length;
              const nextMonths = months.map((m: any) => {
                if (m.key !== ym) return m;
                const needCover = m.coverId === itemId;
                const nextCover = needCover ? nextItems[0] : null;
                return {
                  ...m,
                  count: nextItems.length,
                  animatedCount,
                  ...(needCover ? { coverId: nextCover?.id || '', coverThumb: nextCover?.thumbPath || '' } : {}),
                };
              });
              fs.writeFileSync(moPath, JSON.stringify(nextMonths, null, 2), 'utf-8');
            }

            const cfgPath = path.join(DATA_DIR, 'config.json');
            if (fs.existsSync(cfgPath)) {
              const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
              let cfgChanged = false;
              if (Array.isArray(cfg.featuredTreasureIds) && cfg.featuredTreasureIds.includes(itemId)) {
                cfg.featuredTreasureIds = cfg.featuredTreasureIds.filter((id: string) => id !== itemId);
                cfgChanged = true;
              }
              if (cfg.recommendedItemId === itemId) {
                cfg.recommendedItemId = '';
                cfgChanged = true;
              }
              if (cfgChanged) {
                cfg.updatedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
                fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
              }
            }

            rebuildSearchIndex();
            return sendJson(res, 200, { ok: true, ym, itemId, remaining: nextItems.length });
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/save-meta') {
          try {
            const body = await readJsonBody(req);
            if (Array.isArray(body.events)) {
              fs.writeFileSync(path.join(DATA_DIR, 'events.json'), JSON.stringify(body.events, null, 2), 'utf-8');
            }
            if (Array.isArray(body.series)) {
              fs.writeFileSync(path.join(DATA_DIR, 'series.json'), JSON.stringify(body.series, null, 2), 'utf-8');
            }
            if (Array.isArray(body.months)) {
              fs.writeFileSync(path.join(DATA_DIR, 'months.json'), JSON.stringify(body.months, null, 2), 'utf-8');
            }
            rebuildSearchIndex();
            return sendJson(res, 200, { ok: true });
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/save-config') {
          try {
            const body = await readJsonBody(req);
            const cfgPath = path.join(DATA_DIR, 'config.json');
            const current = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) : {};
            const next = {
              ...current,
              ...(Array.isArray(body.featuredTreasureIds) ? { featuredTreasureIds: body.featuredTreasureIds } : {}),
              ...(typeof body.recommendedItemId === 'string' ? { recommendedItemId: body.recommendedItemId } : {}),
              ...(typeof body.recommendedNote === 'string' ? { recommendedNote: body.recommendedNote } : {}),
              updatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
            };
            fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf-8');
            return sendJson(res, 200, { ok: true, config: next });
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/fetch-hotwords') {
          try {
            const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'fetch_hotwords.py');
            execFile(PYTHON_EXE, [scriptPath], { cwd: PROJECT_ROOT, timeout: 240000 }, (err, stdout, stderr) => {
              if (err) {
                return sendJson(res, 500, { error: err.message, stdout, stderr });
              }
              try {
                const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'hotwords.json'), 'utf-8'));
                return sendJson(res, 200, { ok: true, stdout, data });
              } catch (readErr: any) {
                return sendJson(res, 500, { error: String(readErr?.message || readErr) });
              }
            });
            return;
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        if (req.method === 'POST' && urlPath === '/ingest') {
          try {
            const body = await readJsonBody(req);
            const months = String(body.months || '').trim();
            if (!/^\d{4}-\d{2}(,\d{4}-\d{2})*$/.test(months)) {
              return sendJson(res, 400, { error: 'months must match YYYY-MM[,YYYY-MM]' });
            }
            const scriptPath = path.join(PROJECT_ROOT, 'scripts', 'ingest.py');
            execFile(PYTHON_EXE, [scriptPath, '--months', months], { cwd: PROJECT_ROOT, timeout: 180000 }, (err, stdout, stderr) => {
              if (err) {
                return sendJson(res, 500, { error: err.message, stdout, stderr });
              }
              return sendJson(res, 200, { ok: true, stdout, stderr });
            });
            return;
          } catch (e: any) {
            return sendJson(res, 500, { error: String(e?.message || e) });
          }
        }

        return next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), localMuseumPlugin()],
  server: {
    port: 5178,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          icons: ['lucide-react'],
          supabase: ['@supabase/supabase-js'],
        },
      },
    },
  },
});
