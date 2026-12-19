// Linux production browser benchmark. Build the web app first, then run
// PLAYWRIGHT_PATH=/path/to/playwright-core CHROMIUM_PATH=/path/to/chromium node scripts/bench-browser.mjs [root]
// Each run gets a fresh Chromium process tree. Sum proportional set sizes
// so shared pages count once, including dedicated workers and WASM memory.
import { createRequire } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH ?? 'playwright-core');
const root = resolve(process.argv[2] ?? '.', 'apps/web/dist/client');
const origin = 'https://icon-studio.localhost';
const deviceScaleFactor = Number(process.env.BENCH_DPR ?? 1);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: process.env.BENCH_WEBGL === '1' ? ['--no-proxy-server'] : ['--disable-webgl', '--no-proxy-server'],
});
try {
  const cdp = await browser.newBrowserCDPSession();
  async function memory() {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const readings = await Promise.all(
      processInfo.map(async ({ id }) => {
        try {
          const line = await readFile('/proc/' + id + '/smaps_rollup', 'utf8');
          return Number(line.match(/^Pss:\s+(\d+)/m)[1]);
        } catch (error) {
          if (error.code === 'ENOENT' || error.code === 'ESRCH') {
            return 0;
          }
          throw error;
        }
      }),
    );
    return Math.round((readings.reduce((a, b) => a + b, 0) / 1024) * 10) / 10;
  }
  const page = await browser.newPage({
    deviceScaleFactor,
    viewport: { width: 1440, height: 940 },
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      return route.abort();
    }
    const path = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (path !== root && !path.startsWith(root + sep)) {
      return route.abort();
    }
    const file = await stat(path).catch(() => null);
    return route.fulfill({ path: file?.isFile() ? path : resolve(root, 'index.html') });
  });
  const phases = {};
  async function measure(name, action) {
    let done = false;
    const samples = [];
    const sampling = (async () => {
      do {
        samples.push(await memory());
        await delay(120);
      } while (!done);
    })();
    try {
      await action();
      await delay(700);
    } finally {
      done = true;
      await sampling;
    }
    const end = await memory();
    phases[name] = { peak: Math.max(end, ...samples), end, samples: samples.length };
    process.stderr.write(name + ' ' + JSON.stringify(phases[name]) + '\n');
  }
  const canvas = page.locator('[data-artwork] canvas[aria-label="Icon Preview"]').last();
  await page.addInitScript(() => {
    const draw = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'putImageData').value;
    window.framesPainted = 0;
    let previousX;
    const record = (event) => {
      if (window.edit && (event.type === 'keydown' || (event.buttons === 1 && event.clientX !== previousX))) {
        previousX = event.clientX;
        window.edit.inputs.push(performance.now());
      }
    };
    addEventListener('keydown', record, true);
    addEventListener('pointermove', record, true);
    CanvasRenderingContext2D.prototype.putImageData = function (...args) {
      const value = draw.apply(this, args);
      if (this.canvas.matches('[data-artwork] canvas[aria-label="Icon Preview"]')) {
        window.framesPainted++;
        // A paint opportunity, not a hardware presentation timestamp. Multiple
        // canvas writes before the same animation frame count as one update.
        const edit = window.edit;
        if (edit && !edit.scheduled && edit.inputs.length) {
          edit.scheduled = true;
          requestAnimationFrame(() => {
            edit.frames.push(performance.now());
            edit.scheduled = false;
          });
        }
      }
      return value;
    };
  });
  await measure('home', async () => {
    await page.goto(origin);
    await page.getByText('Glass Layers', { exact: true }).first().waitFor();
  });
  await measure('open', async () => {
    await page.getByText('Glass Layers', { exact: true }).first().click();
    await canvas.waitFor();
    await page.waitForFunction(() => window.framesPainted > 0);
  });
  async function edits(name, action) {
    await measure(name, async () => {
      await page.evaluate(() => {
        window.edit = { inputs: [], frames: [] };
      });
      await action();
      await page.waitForFunction(
        () => window.edit.frames.length && !window.edit.scheduled && !document.querySelector('.render-indicator'),
      );
    });
    const { inputs, frames, lastChange } = await page.evaluate(() => {
      const result = window.edit;
      window.edit = null;
      return result;
    });
    const gaps = frames
      .slice(1)
      .map((time, i) => time - frames[i])
      .sort((a, b) => a - b);
    const end = lastChange ?? inputs.at(-1);
    if (frames.length < 2 || frames.at(-1) < end) {
      throw Error('Incomplete edit sequence for ' + name);
    }
    phases[name].timing = {
      inputs: inputs.length,
      frames: frames.length,
      firstMs: Math.round(frames[0] - inputs[0]),
      finalMs: Math.round(frames.at(-1) - end),
      gapP95Ms: Math.round(gaps[Math.ceil(gaps.length * 0.95) - 1]),
    };
  }
  for (const [index, name] of [
    [0, 'top'],
    [1, 'lower'],
  ]) {
    await page
      .locator('[data-layer="' + index + '"]')
      .first()
      .click();
    await delay(350);
    await edits(name, async () => {
      // Issue edits continuously, without blocking on the previous render.
      for (let i = 0; i < 100; i++) {
        await page.keyboard.press(i < 50 ? 'ArrowRight' : 'ArrowLeft');
        await delay(16);
      }
    });
  }
  async function drag(name, box, distance) {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await edits(name, async () => {
      await page.mouse.move(x + distance, y, { steps: Math.abs(distance) });
      await page.mouse.up();
    });
  }
  // The center of Glass Layers is inside the lower droplet.
  const nativeSize = await canvas.evaluate((element) => element.width);
  await drag('drag', await canvas.boundingBox(), 100);
  if ((await canvas.evaluate((element) => element.width)) !== nativeSize) {
    throw Error('The drag finished without restoring the full-resolution preview');
  }
  await page.locator('[data-layer="0"]').first().click();
  await delay(350);
  const slider = page.getByRole('slider', { name: 'Highlight', exact: true });
  // A thumb can snap to the same value on successive pointer moves.
  await slider.evaluate((element) => {
    new MutationObserver(() => {
      if (window.edit) {
        window.edit.lastChange = window.edit.inputs.at(-1);
      }
    }).observe(element, { attributes: true, attributeFilter: ['aria-valuetext'] });
  });
  await drag('highlight', await slider.boundingBox(), -35);
  await measure('export', async () => {
    await page.keyboard.press('Control+e');
    const download = page.waitForEvent('download');
    await page
      .getByRole('button', { name: /Download ZIP/ })
      .last()
      .click();
    const zip = await download;
    if ((await zip.failure()) || !(await stat(await zip.path())).size) {
      throw Error('Failed to export');
    }
  });
  await delay(3000);
  if (errors.length) {
    throw Error(errors.join('\n'));
  }
  process.stdout.write(
    JSON.stringify({
      version: browser.version(),
      deviceScaleFactor,
      webglAllowed: process.env.BENCH_WEBGL === '1',
      root,
      unit: 'MiB PSS',
      phases,
      idle: await memory(),
    }) + '\n',
  );
} catch (error) {
  process.stderr.write((await browser.contexts()[0].pages()[0].locator('body').innerText()).slice(0, 450));
  throw error;
} finally {
  await browser.close();
}
