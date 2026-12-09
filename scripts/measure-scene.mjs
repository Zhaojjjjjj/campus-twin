import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.goto(process.env.TWIN_TEST_URL || 'http://127.0.0.1:5291');
  await page.waitForFunction(() => Boolean(window.__twin));
  const result = await page.evaluate(
    async generate => {
      if (generate) {
        const response=await fetch('./api/space');
        if (response.ok && response.headers.get('Content-Type')?.includes('application/json') && (await response.json()).length)
          throw new Error('请在只有内置样板的开发数据库中校验或更新基础目录');
      }
      const twin = window.__twin;
      const nextFrame = () =>
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await nextFrame();
      const firstFrameMs = Math.round(performance.now());
      const heap = () => performance.memory?.usedJSHeapSize;
      const initialHeap = heap();
      const geometry = twin.engine.renderer.info.memory.geometries;
      const start = performance.now();
      twin.enterBuilding('A');
      twin.enterFloor(2);
      await nextFrame();
      const metrics = {
        firstFrameMs,
        floorMs: Math.round(performance.now() - start),
        initialHeap,
        floorHeap: heap(),
        overviewGeometries: geometry,
        floorGeometries: twin.engine.renderer.info.memory.geometries
      };
      if (!generate) return { metrics };
      const floors = [];
      for (const building of twin.buildings) {
        const list = [];
        for (let index = 0; index < building.cfg.floors; index++) {
          const floor = building.loadFloor?.(index) ?? building.floors[index];
          list.push({ assets: floor.assets.map(({ info }) => info) });
        }
        floors.push({ id: building.cfg.id, floors: list });
      }
      return {
        metrics,
        floors,
        elevators: twin.buildings.flatMap(b => b.elevatorIds.map(id => twin.store.assets.get(id)))
      };
    },
    process.argv.includes('--catalog') || process.argv.includes('--check')
  );
  console.log(result.metrics);
  if (result.floors) {
    const fields = ['id', 'type', 'name', 'roomId', 'roomName', 'meta'];
    const meta = [],
      keys = new Map();
    const catalog = result.floors.map(({ id, floors }) => ({
      id,
      floors: floors.map(({ assets }) => ({
        rows: assets.map(asset =>
          fields.map(field => {
            if (field !== 'meta') return asset[field] ?? null;
            const key = JSON.stringify(asset.meta);
            if (!keys.has(key)) {
              keys.set(key, meta.length);
              meta.push(asset.meta);
            }
            return keys.get(key);
          })
        )
      }))
    }));
    const filename = new URL('../src/data/model-catalog.json', import.meta.url);
    const output = JSON.stringify({ catalog, meta, elevators: result.elevators }) + '\n';
    if (process.argv.includes('--check')) {
      if ((await readFile(filename, 'utf8')) !== output)
        throw new Error('模型清单与场景不一致，请运行 --catalog 重建');
      console.log('完整楼层模型与搜索清单一致');
    } else await writeFile(filename, output);
  }
} finally {
  await browser.close();
}
