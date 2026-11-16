/** HUD：顶栏、楼栋列表、楼层坞、面包屑、事件流、告警横幅、悬停提示 */
export interface HudCallbacks {
  onBuilding(id: string): void;
  onFloor(idx: number): void;
  onHome(): void;
  onBuildingLevel(): void;
  onAlarm(): void;
  onExplode(): void;
  onTime(h: number): void;
}

export interface HudBldItem {
  id: string;
  name: string;
  desc: string;
  floors: number;
}

export interface Hud {
  setBuildings(items: HudBldItem[]): void;
  setContext(mode: 'campus' | 'building' | 'floor', buildingId?: string, floorIdx?: number): void;
  showDetail(el: HTMLElement): void;
  hideDetail(): void;
  tooltip(html: string | null, x?: number, y?: number): void;
  alarm(on: boolean): void;
  pushLog(text: string): void;
  setClock(text: string): void;
  setSource(label: string): void;
  setFps(n: number): void;
  setStats(items: { label: string; value: string }[]): void;
}

export function createHud(root: HTMLElement, cb: HudCallbacks): Hud {
  root.innerHTML = `
    <header class="topbar">
      <div class="brand"><span class="dot"></span><b>智谷科创园 · 数字孪生平台</b><span class="clock" id="hud-clock">10:00</span></div>
      <div class="top-actions">
        <div class="time-ctl" title="模拟一天中的时间">🕑<input id="time-slider" type="range" min="0" max="24" step="0.1" value="10" /><span id="time-val">10:00</span></div>
        <button id="btn-explode" class="btn" style="display:none">楼层爆炸</button>
        <button id="btn-alarm" class="btn warn">消防演练</button>
        <span class="badge"><i></i><span id="src-label">模拟数据</span></span>
      </div>
    </header>
    <nav class="crumb" id="crumb"></nav>
    <aside class="panel left">
      <h3>楼栋</h3>
      <div id="bld-list"></div>
      <h3>资产总览</h3>
      <div id="asset-stats" class="stats"></div>
    </aside>
    <aside class="panel detail" id="detail" style="display:none"></aside>
    <div class="floor-dock" id="floor-dock" style="display:none"></div>
    <div class="ticker" id="ticker"></div>
    <div class="banner" id="alarm-banner" style="display:none">⚠ 消防演练进行中 —— 疏散指示 / 声光报警 / 电梯回 1 层联动中</div>
    <div class="tooltip" id="tooltip" style="display:none"></div>
    <div class="help">左键拖动旋转 · 滚轮缩放 · 单击选择 · 双击楼栋进入 · Esc 返回上级</div>
    <div class="fps" id="fps"></div>
  `;

  const $ = (id: string) => root.querySelector('#' + id) as HTMLElement;
  const bldList = $('bld-list');
  const dock = $('floor-dock');
  const crumb = $('crumb');
  const detail = $('detail');
  const tooltip = $('tooltip');
  const ticker = $('ticker');
  const banner = $('alarm-banner');

  let curMode: string = 'campus';
  let curBld: string | undefined;
  let curFloor: number | undefined;
  let explodeOn = false;
  let bldItems: HudBldItem[] = [];

  $('btn-alarm').addEventListener('click', () => cb.onAlarm());
  $('btn-explode').addEventListener('click', () => {
    explodeOn = !explodeOn;
    ($('btn-explode') as HTMLButtonElement).classList.toggle('on', explodeOn);
    cb.onExplode();
  });
  const slider = $('time-slider') as HTMLInputElement;
  slider.addEventListener('input', () => {
    const h = Number(slider.value);
    $('time-val').textContent = fmtH(h);
    cb.onTime(h);
  });

  const fmtH = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

  const hud: Hud = {
    setBuildings(items) {
      bldItems = items;
      bldList.innerHTML = items
        .map(
          (b) => `
        <div class="bld-item" data-id="${b.id}">
          <b>${b.name}</b>
          <span>${b.desc} · ${b.floors}层</span>
        </div>`
        )
        .join('');
      bldList.querySelectorAll('.bld-item').forEach((el) => {
        el.addEventListener('click', () => cb.onBuilding((el as HTMLElement).dataset.id!));
      });
    },
    setContext(mode, buildingId, floorIdx) {
      curMode = mode;
      curBld = buildingId;
      curFloor = floorIdx;
      // 楼栋列表高亮
      bldList.querySelectorAll('.bld-item').forEach((el) => {
        el.classList.toggle('active', (el as HTMLElement).dataset.id === buildingId);
      });
      // 楼层坞
      if (mode !== 'campus' && buildingId) {
        const item = bldItems.find((b) => b.id === buildingId);
        if (item) {
          dock.style.display = 'flex';
          dock.innerHTML = Array.from({ length: item.floors }, (_, i) => `<button data-f="${i}" class="${i === floorIdx ? 'active' : ''}">${i === 0 ? '1F' : i + 1 + 'F'}</button>`).join('');
          dock.querySelectorAll('button').forEach((b) =>
            b.addEventListener('click', () => cb.onFloor(Number((b as HTMLElement).dataset.f)))
          );
        }
      } else {
        dock.style.display = 'none';
      }
      $('btn-explode').style.display = mode === 'building' ? '' : 'none';
      if (mode !== 'building') {
        explodeOn = false;
        ($('btn-explode') as HTMLButtonElement).classList.remove('on');
      }
      // 面包屑
      const bName = bldItems.find((b) => b.id === buildingId)?.name ?? '';
      crumb.innerHTML =
        (buildingId ? ` <i>›</i> <span class="crumb-item" data-l="bld">${bName}</span>` : '') +
        (floorIdx !== undefined ? ` <i>›</i> <span class="crumb-item cur">${floorIdx === 0 ? '1F' : (floorIdx + 1) + 'F'}</span>` : '');
      crumb.querySelectorAll('[data-l]').forEach((el) => {
        el.addEventListener('click', () => {
          const l = (el as HTMLElement).dataset.l;
          if (l === 'home') cb.onHome();
          else cb.onBuildingLevel();
        });
      });
    },
    showDetail(el) {
      detail.innerHTML = '';
      detail.appendChild(el);
      detail.style.display = '';
    },
    hideDetail() {
      detail.style.display = 'none';
      detail.innerHTML = '';
    },
    tooltip(html, x, y) {
      if (!html) {
        tooltip.style.display = 'none';
        return;
      }
      tooltip.innerHTML = html;
      tooltip.style.display = '';
      tooltip.style.left = (x ?? 0) + 14 + 'px';
      tooltip.style.top = (y ?? 0) + 14 + 'px';
    },
    alarm(on) {
      banner.style.display = on ? '' : 'none';
      banner.classList.toggle('flash', on);
      ($('btn-alarm') as HTMLButtonElement).classList.toggle('on', on);
    },
    pushLog(text) {
      const row = document.createElement('div');
      row.className = 'log-row';
      const t = new Date();
      row.innerHTML = `<span>${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}</span>${text}`;
      ticker.prepend(row);
      while (ticker.children.length > 5) ticker.lastChild?.remove();
    },
    setClock(text) {
      $('hud-clock').textContent = text;
    },
    setSource(label) {
      $('src-label').textContent = label;
    },
    setFps(n) {
      $('fps').textContent = `${n} FPS`;
    },
    setStats(items) {
      $('asset-stats').innerHTML = items
        .map((i) => `<div class="stat"><span>${i.label}</span><b>${i.value}</b></div>`)
        .join('');
    }
  };

  return hud;
}
