import type { ExhibitItem, HistoricalEvent, MuseumConfig } from '../types';
import { getDisplayTitle, resolveAssetUrl } from './data';

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const chars = Array.from(text);
  const lines: string[] = [];
  let line = '';
  for (const ch of chars) {
    if (ch === '\n') {
      lines.push(line);
      line = '';
      continue;
    }
    const test = line + ch;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = ch;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function loadCorsImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片跨域或加载失败'));
    img.src = src;
  });
}

export async function exportArtifactCardPng(opts: {
  item: ExhibitItem;
  config: MuseumConfig;
  events: HistoricalEvent[];
  theme: 'light' | 'dark';
  seriesCount?: number;
}): Promise<void> {
  const { item, config, events, theme, seriesCount } = opts;
  const imgUrl = resolveAssetUrl(config, item.year, item.fullPath);
  const img = await loadCorsImage(imgUrl);

  const W = 1080;
  const PAD = 68;
  const innerW = W - PAD * 2;
  const maxImgH = 980;
  const ratio = Math.min(innerW / img.width, maxImgH / img.height, 1.8);
  const drawW = Math.round(img.width * ratio);
  const drawH = Math.round(img.height * ratio);

  const captionText = item.caption?.trim() || '本件文物暂未补充历史注记，待馆长与亲历者考据。';
  const eventLabels = item.eventIds
    .map((id) => events.find((e) => e.id === id)?.title)
    .filter(Boolean)
    .join(' · ');

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;
  mctx.font = '400 28px "Noto Sans SC", system-ui, sans-serif';
  const captionLines = wrapText(mctx, captionText, innerW - 32).slice(0, 6);

  const H = 170 + drawH + 88 + captionLines.length * 44 + (eventLabels ? 52 : 0) + 170;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const palette =
    theme === 'dark'
      ? {
          bg: '#141210',
          frame: '#1f1b17',
          ink: '#f1e9db',
          muted: '#b2a694',
          border: '#4d4337',
          accent: '#d95344',
          gold: '#c9a55c',
        }
      : {
          bg: '#f6f1e7',
          frame: '#fbf8f2',
          ink: '#1e1b18',
          muted: '#5e5449',
          border: '#c7b89e',
          accent: '#b43326',
          gold: '#947236',
        };

  // 背景
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  // 外层金线双框
  ctx.strokeStyle = palette.gold;
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, W - 48, H - 48);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(32, 32, W - 64, H - 64);

  // 顶部馆名与编号
  ctx.fillStyle = palette.ink;
  ctx.font = '700 40px "Noto Serif SC", "SimSun", serif';
  ctx.fillText('弔图博物馆', PAD, 98);

  ctx.fillStyle = palette.muted;
  ctx.font = '500 22px "Noto Sans SC", system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`馆藏编号 ${item.catalogNo}`, W - PAD, 92);
  ctx.textAlign = 'left';

  // 金线分隔
  ctx.strokeStyle = palette.border;
  ctx.beginPath();
  ctx.moveTo(PAD, 126);
  ctx.lineTo(W - PAD, 126);
  ctx.stroke();

  // 图片展框
  const imgX = Math.round((W - drawW) / 2);
  const imgY = 158;
  ctx.fillStyle = palette.frame;
  ctx.fillRect(imgX - 14, imgY - 14, drawW + 28, drawH + 28);
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(imgX - 14, imgY - 14, drawW + 28, drawH + 28);
  ctx.drawImage(img, imgX, imgY, drawW, drawH);

  // 标题与年代
  let curY = imgY + drawH + 74;
  ctx.fillStyle = palette.ink;
  ctx.font = '700 34px "Noto Serif SC", "SimSun", serif';
  const title = getDisplayTitle(item);
  ctx.fillText(seriesCount && seriesCount > 1 ? `${title}（共 ${seriesCount} 页）` : title, PAD, curY);

  curY += 40;
  ctx.fillStyle = palette.muted;
  ctx.font = '400 24px "Noto Sans SC", system-ui, sans-serif';
  ctx.fillText(`${item.year} 年 ${item.month} 月 · ${item.material} · ${item.condition}`, PAD, curY);

  if (eventLabels) {
    curY += 44;
    ctx.fillStyle = palette.accent;
    ctx.font = '600 24px "Noto Sans SC", system-ui, sans-serif';
    ctx.fillText(`关联事件：${eventLabels}`, PAD, curY);
  }

  // 注释正文
  curY += 54;
  ctx.fillStyle = palette.ink;
  ctx.font = '400 28px "Noto Sans SC", system-ui, sans-serif';
  for (const ln of captionLines) {
    ctx.fillText(ln, PAD, curY);
    curY += 44;
  }

  // 底部印章与署名
  const sealSize = 74;
  const sealX = W - PAD - sealSize;
  const sealY = H - PAD - sealSize + 8;
  ctx.fillStyle = palette.accent;
  ctx.fillRect(sealX, sealY, sealSize, sealSize);
  ctx.strokeStyle = '#f6f1e7';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(sealX + 6, sealY + 6, sealSize - 12, sealSize - 12);
  ctx.fillStyle = '#f6f1e7';
  ctx.font = '700 36px "Noto Serif SC", "SimSun", serif';
  ctx.textAlign = 'center';
  ctx.fillText(item.isTreasure ? '镇' : '弔', sealX + sealSize / 2, sealY + 50);
  ctx.textAlign = 'left';

  ctx.fillStyle = palette.muted;
  ctx.font = '400 22px "Noto Sans SC", system-ui, sans-serif';
  ctx.fillText('新世代电子史书 · litgamemt.github.io/diaotu-museum', PAD, H - PAD - 12);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.catalogNo}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}
