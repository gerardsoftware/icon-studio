import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';

const font = import.meta.resolve('@fontsource-variable/geist/files/geist-latin-wght-normal.woff2');
if (!GlobalFonts.registerFromPath(fileURLToPath(font), 'Geist')) {
  throw new Error('Could not load Geist for social cards.');
}

const publicDir = new URL('../public/', import.meta.url);
const icon = await loadImage(fileURLToPath(new URL('icon-512.png', publicDir)));

function render(height) {
  const canvas = createCanvas(1200, height);
  const ctx = canvas.getContext('2d');
  const x = 904;
  const y = height / 2;
  const radius = 178;
  const background = ctx.createRadialGradient(x, y, 90, x, y, 680);
  background.addColorStop(0, '#ffe5cb');
  background.addColorStop(0.7, '#fffbf7');
  background.addColorStop(1, '#fffdfb');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, height);

  // Echo the editor's dot grid and keylines around the exported app icon.
  ctx.translate(x, y);
  ctx.fillStyle = '#8c5a352b';
  for (let i = -940; i < 310; i += 20) {
    for (let j = -320; j <= 320; j += 20) {
      ctx.beginPath();
      ctx.arc(i, j, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.strokeStyle = '#dd772a66';
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(-280, -radius);
    ctx.lineTo(280, -radius);
    ctx.moveTo(0, 0);
    ctx.lineTo(232, 232);
    ctx.stroke();
    ctx.rotate(Math.PI / 2);
  }
  ctx.beginPath();
  ctx.arc(0, 0, 228, 0, Math.PI * 2);
  ctx.stroke();
  ctx.save();
  ctx.shadowColor = '#ac480540';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 20;
  ctx.drawImage(icon, -radius, -radius, radius * 2, radius * 2);
  ctx.restore();
  ctx.strokeStyle = '#e77319';
  ctx.lineWidth = 2;
  ctx.strokeRect(-radius, -radius, 2 * radius, 2 * radius);
  ctx.fillStyle = '#ffffff';
  for (const u of [-radius, radius]) {
    for (const v of [-radius, radius]) {
      ctx.fillRect(u - 6, v - 6, 12, 12);
      ctx.strokeRect(u - 6, v - 6, 12, 12);
    }
  }

  ctx.resetTransform();
  ctx.fillStyle = '#211b18';
  ctx.font = 'bold 102px Geist';
  ctx.letterSpacing = '-4px';
  ctx.fillText('Icon Studio', 78, y + 5);
  ctx.fillStyle = '#62574f';
  ctx.font = '38px Geist';
  ctx.letterSpacing = '-1.2px';
  ctx.fillText('One icon for every platform.', 84, y + 70);
  return canvas.toBuffer('image/png');
}

await writeFile(new URL('og.png', publicDir), render(630));
await writeFile(new URL('twitter.png', publicDir), render(600));
