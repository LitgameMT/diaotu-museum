import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const PROJECT_ROOT = path.resolve(__dirname);
const DATA_DIR = path.join(PROJECT_ROOT, 'public', 'data');
const ITEMS_DIR = path.join(DATA_DIR, 'items');
const ASSETS_PARENT = path.dirname(PROJECT_ROOT); // G:\ai-study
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
  },
});
