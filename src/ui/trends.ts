import type { AssetInfo } from '../data/types';
import { operationsRequest, showOperationError } from './operations';
import { escapeHtml as h } from './html';

type Metric = 'temp' | 'humidity' | 'co2';
interface Sample {
  atMs: number;
  temp: number | null;
  humidity: number | null;
  co2: number | null;
}
interface Trend {
  assetId: string;
  start: number;
  end: number;
  samples: Sample[];
  events: { atMs: number; status: string }[];
}
const metrics: Record<Metric, string> = { temp: '温度（°C）', humidity: '湿度（%）', co2: 'CO₂（ppm）' };
const states: Record<string, string> = { alarm: '告警', warning: '预警', online: '恢复', offline: '离线' };
const stamp = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
function chart(data: Trend, key: Metric) {
  const points = data.samples.filter((s) => s[key] !== null);
  if (!points.length) return '<p>此时间范围内没有该指标的采样。</p>';
  const values = points.map((p) => p[key]!);
  const min = Math.min(...values),
    max = Math.max(...values);
  const x = (ms: number) => 8 + (584 * (ms - data.start)) / Math.max(60000, data.end - data.start);
  const y = (v: number) => (max === min ? 52 : 96 - (88 * (v - min)) / (max - min));
  let path = '',
    dots = '',
    previous = -Infinity;
  for (const p of points) {
    const px = x(p.atMs).toFixed(2),
      py = y(p[key]!).toFixed(2);
    path += (p.atMs - previous <= 60000 ? 'L' : 'M') + px + ' ' + py + ' ';
    dots += `<circle cx="${px}" cy="${py}" r="1.5"><title>${stamp(p.atMs)} · ${p[key]}</title></circle>`;
    previous = p.atMs;
  }
  const marks = data.events
    .map(
      (e) =>
        `<path d="M${x(e.atMs)} 4v96" stroke="#96602a" stroke-dasharray="3 4"><title>${states[e.status]} · ${stamp(e.atMs)}</title></path>`
    )
    .join('');
  return `<figure class="sensor-trend"><figcaption>${metrics[key]} · 最低 ${min} / 最高 ${max} · ${points.length} 个采样分钟</figcaption>
    <svg viewBox="0 0 600 104" role="img" aria-label="${metrics[key]} 近24小时趋势">${marks}<path d="${path}" stroke="#28604d" stroke-width="2" fill="none"/><g fill="#28604d">${dots}</g></svg>
    <div><time>${stamp(data.start)}</time><time>${stamp(data.end)}</time></div></figure>`;
}
export function mountTrends(
  pane: HTMLElement,
  assets: ReadonlyMap<string, AssetInfo>,
  selected: string,
  login: () => void
) {
  const controller = new AbortController(),
    signal = controller.signal;
  let version = 0;
  const sensors = [...assets.values()].filter((a) => a.type === 'sensor');
  pane.innerHTML = `<h3>设备历史趋势</h3><label class="workspace-field">环境传感器<select>${sensors.map((a) => `<option value="${h(a.id)}">${h(a.buildingName)} · ${a.floorIdx + 1}F · ${h(a.name)} · ${h(a.id)}</option>`).join('')}</select></label>
    <button class="workspace-button" data-refresh>刷新近 24 小时</button><div data-trend aria-live="polite"></div>`;
  const select = pane.querySelector('select')!,
    output = pane.querySelector<HTMLElement>('[data-trend]')!;
  if (sensors.some((a) => a.id === selected)) select.value = selected;
  async function load() {
    const token = ++version;
    output.textContent = '正在读取现场采样…';
    try {
      const data = await operationsRequest<Trend>(
        'telemetry/history?modelId=' + encodeURIComponent(select.value),
        signal
      );
      if (signal.aborted || token !== version) return;
      output.innerHTML =
        '<p>常驻采集 · 实物 ' +
        h(data.assetId) +
        ' · 每分钟最后读数，空白表示未收到采样。</p>' +
        (Object.keys(metrics) as Metric[])
          .map((key) => '<h4>' + metrics[key] + '</h4>' + chart(data, key))
          .join('') +
        '<h4>告警与恢复</h4>' +
        (data.events.length
          ? '<ul>' +
            data.events.map((e) => '<li>' + stamp(e.atMs) + ' · ' + h(states[e.status]) + '</li>').join('') +
            '</ul>'
          : '<p>近 24 小时无事件</p>');
    } catch (e) {
      if (!signal.aborted && token === version) showOperationError(output, e, login);
    }
  }
  select.onchange = () => void load();
  pane.querySelector<HTMLButtonElement>('[data-refresh]')!.onclick = () => void load();
  void load();
  return () => controller.abort();
}
