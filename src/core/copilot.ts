/** Native Spatial Copilot: structured spatial tools over TwinStore, Search & DeepLink with offline deterministic intent engine and optional LLM endpoint hook. */
import { formatDeepLink } from './deeplink';
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetType } from '../data/types';
import type { TwinStore } from '../data/store';
import type { HeatmapMode } from '../world/heatmap';
import type { SearchRoomItem } from '../ui/search';

export interface CopilotToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface CopilotActionItem {
  id: string;
  label: string;
  detail: string;
  badge?: string;
  severity?: 'normal' | 'warning' | 'alarm' | 'stale';
  deepLink?: string;
  run: () => void;
}

export interface CopilotResponse {
  answer: string;
  toolCalls: { tool: string; args: Record<string, unknown> }[];
  items: CopilotActionItem[];
  deepLink?: string;
}

export interface CopilotHost {
  store: TwinStore;
  getRooms(): SearchRoomItem[];
  navigateToCampus(): void;
  navigateToBuilding(buildingId: string): void;
  navigateToFloor(buildingId: string, floorIdx: number): void;
  navigateToRoom(buildingId: string, floorIdx: number, roomId: string): void;
  navigateToAsset(assetId: string, focus?: boolean): void;
  setHeatmap(mode: HeatmapMode): void;
  setTimeOfDay(hour: number): void;
  toggleTimeline?(open?: boolean): void;
  exitReplay?(): void;
}

export interface CopilotEndpointConfig {
  url: string;
  apiKey?: string;
  model: string;
}

export const COPILOT_TOOLS: readonly CopilotToolDef[] = [
  {
    name: 'summarize_campus',
    description: '汇总当前园区资产总数、告警数、离线数与传感器数据新鲜度状态。',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'query_abnormal',
    description: '检索全园区或指定楼栋的报警、告警与离线设备。',
    parameters: {
      type: 'object',
      properties: {
        buildingId: { type: 'string', description: '可选楼栋编号（A/B/C/D）' },
        limit: { type: 'number', description: '最多返回条数' }
      }
    }
  },
  {
    name: 'query_sensors',
    description: '按温度、CO2、湿度排序或筛查数据过期的环境传感器与房间。',
    parameters: {
      type: 'object',
      properties: {
        metric: { type: 'string', enum: ['temperature', 'co2', 'humidity'] },
        order: { type: 'string', enum: ['desc', 'asc'] },
        buildingId: { type: 'string' },
        onlyStale: { type: 'boolean' },
        limit: { type: 'number' }
      }
    }
  },
  {
    name: 'navigate',
    description: '将三维镜头飞向指定楼栋、楼层、房间或资产，并同步深链。',
    parameters: {
      type: 'object',
      properties: {
        buildingId: { type: 'string' },
        floorIdx: { type: 'number' },
        roomId: { type: 'string' },
        assetId: { type: 'string' }
      }
    }
  },
  {
    name: 'set_heatmap',
    description: '切换三维空间热力图层模式（temperature / co2 / alarm / off）。',
    parameters: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['off', 'temperature', 'co2', 'alarm'] } },
      required: ['mode']
    }
  },
  {
    name: 'control_view',
    description: '切换昼夜场景时间或打开/退出 4D 时间轴回放。',
    parameters: {
      type: 'object',
      properties: {
        timeOfDay: { type: 'number' },
        timelineOpen: { type: 'boolean' },
        exitReplay: { type: 'boolean' }
      }
    }
  }
];

function extractBuildingId(text: string): string | undefined {
  const m = text.match(/(?:^|[^A-Za-z])([A-Da-d])\s*(?:座|楼|栋|号楼|building)/i)
    ?? text.match(/building\s*([A-Da-d])\b/i);
  return m ? m[1].toUpperCase() : undefined;
}

function extractFloorIdx(text: string): number | undefined {
  const mNum = text.match(/(\d{1,2})\s*(?:F|f|楼|层)/);
  if (mNum) {
    const num = Number(mNum[1]);
    if (Number.isInteger(num) && num >= 1 && num <= 50) return num - 1;
  }
  const cnMap: Record<string, number> = { 一: 0, 二: 1, 三: 2, 四: 3, 五: 4, 六: 5, 七: 6, 八: 7 };
  const mCn = text.match(/([一二三四五六七八])\s*(?:楼|层)/);
  return mCn ? cnMap[mCn[1]] : undefined;
}

function readMetricNumber(metrics: Record<string, number | string> | undefined, keys: readonly string[]): { key: string; value: number } | null {
  if (!metrics) return null;
  for (const key of keys) {
    const raw = metrics[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return { key, value: raw };
    if (typeof raw === 'string') {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) return { key, value: parsed };
    }
  }
  return null;
}

export class SpatialCopilot {
  private endpoint: CopilotEndpointConfig | null = null;

  constructor(private readonly host: CopilotHost) {}

  configureEndpoint(config: CopilotEndpointConfig | null): void {
    this.endpoint = config;
  }

  getTools(): readonly CopilotToolDef[] {
    return COPILOT_TOOLS;
  }

  executeTool(name: string, args: Record<string, unknown> = {}): CopilotResponse {
    const { store } = this.host;
    switch (name) {
      case 'summarize_campus': {
        const rooms = this.host.getRooms();
        const total = store.assets.size;
        const warnings = store.getWarningAssets();
        let offline = 0;
        let staleSensors = 0;
        for (const info of store.assets.values()) {
          const st = store.getState(info.id);
          if (st?.status === 'offline') offline++;
          if (info.type === 'sensor') {
            const metricMap = store.getSensorMetricFreshness(info.id);
            const hasStaleMetric = metricMap ? [...metricMap.values()].some(m => m.status === 'stale') : false;
            if (hasStaleMetric || store.getFreshness(info.id).stale) staleSensors++;
          }
        }
        const items: CopilotActionItem[] = warnings.slice(0, 5).map(info => this.makeAssetItem(info, store.getState(info.id)?.status === 'alarm' ? '报警' : '告警', store.getState(info.id)?.status === 'alarm' ? 'alarm' : 'warning'));
        return {
          answer: `当前园区共注册 ${total.toLocaleString()} 个资产、${rooms.length} 个房间；数据源「${store.sourceLabel}」（${store.sourceHealth.status}）。告警/报警 ${warnings.length} 项，离线 ${offline} 项，过期传感器 ${staleSensors} 个。`,
          toolCalls: [{ tool: name, args }],
          items
        };
      }

      case 'query_abnormal': {
        const buildingId = typeof args.buildingId === 'string' ? args.buildingId.toUpperCase() : undefined;
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(20, Math.round(args.limit)) : 8;
        const matches: { info: AssetInfo; severity: 'alarm' | 'warning' | 'stale'; badge: string }[] = [];
        for (const info of store.assets.values()) {
          if (buildingId && info.buildingId !== buildingId) continue;
          const st = store.getState(info.id)?.status;
          if (st === 'alarm') matches.push({ info, severity: 'alarm', badge: '报警' });
          else if (st === 'warning') matches.push({ info, severity: 'warning', badge: '告警' });
          else if (st === 'offline') matches.push({ info, severity: 'stale', badge: '离线' });
        }
        const order = { alarm: 0, warning: 1, stale: 2 };
        matches.sort((a, b) => order[a.severity] - order[b.severity]);
        const items = matches.slice(0, limit).map(m => this.makeAssetItem(m.info, m.badge, m.severity));
        if (items.length === 0) {
          return {
            answer: `${buildingId ? `${buildingId}座` : '全园区'}当前没有报警、告警或离线设备。`,
            toolCalls: [{ tool: name, args }],
            items: []
          };
        }
        const first = matches[0].info;
        return {
          answer: `${buildingId ? `${buildingId}座` : '全园区'}共发现 ${matches.length} 项异常设备，首要异常为 ${first.name}（${first.buildingId}座 ${floorLabel(first.floorIdx)}）。`,
          toolCalls: [{ tool: name, args }],
          items,
          deepLink: formatDeepLink({ buildingId: first.buildingId, floorIdx: first.floorIdx, roomId: first.roomId, assetId: first.id })
        };
      }

      case 'query_sensors': {
        const metric = args.metric === 'co2' || args.metric === 'humidity' ? args.metric : 'temperature';
        const order = args.order === 'asc' ? 'asc' : 'desc';
        const onlyStale = Boolean(args.onlyStale);
        const buildingId = typeof args.buildingId === 'string' ? args.buildingId.toUpperCase() : undefined;
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(15, Math.round(args.limit)) : 5;
        const keys = metric === 'co2' ? ['CO2', 'CO₂', 'co2'] : metric === 'humidity' ? ['湿度', 'humidity'] : ['温度', 'temp', 'temperature'];
        const unit = metric === 'co2' ? ' ppm' : metric === 'humidity' ? '%' : '°C';
        const label = metric === 'co2' ? 'CO₂' : metric === 'humidity' ? '湿度' : '温度';

        const rows: { info: AssetInfo; value?: number; stale: boolean }[] = [];
        for (const info of store.assets.values()) {
          if (info.type !== 'sensor') continue;
          if (buildingId && info.buildingId !== buildingId) continue;
          const st = store.getState(info.id);
          const reading = readMetricNumber(st?.metrics, keys);
          const metricFresh = reading ? store.getSensorMetricFreshness(info.id)?.get(reading.key) : undefined;
          const stale = Boolean(
            st?.status === 'offline' ||
            st?.status === 'unknown' ||
            metricFresh?.status === 'stale' ||
            store.getFreshness(info.id).stale
          );
          if (onlyStale) {
            if (stale) rows.push({ info, value: reading?.value, stale: true });
          } else if (reading) {
            rows.push({ info, value: reading.value, stale });
          }
        }

        if (onlyStale) {
          const items = rows.slice(0, limit).map(r => this.makeAssetItem(r.info, '数据过期', 'stale'));
          return {
            answer: rows.length
              ? `${buildingId ? `${buildingId}座` : '全园区'}共有 ${rows.length} 个传感器数据过期或离线。`
              : `${buildingId ? `${buildingId}座` : '全园区'}所有环境传感器读数均在新鲜期内。`,
            toolCalls: [{ tool: name, args }],
            items
          };
        }

        rows.sort((a, b) => {
          const va = a.value ?? 0, vb = b.value ?? 0;
          return order === 'desc' ? vb - va : va - vb;
        });
        const top = rows.slice(0, limit);
        if (!top.length) {
          return {
            answer: `${buildingId ? `${buildingId}座` : '全园区'}暂未收到有效的${label}读数。`,
            toolCalls: [{ tool: name, args }],
            items: []
          };
        }
        const leader = top[0];
        const items = top.map(r => this.makeAssetItem(
          r.info,
          `${r.value}${unit}${r.stale ? ' · 过期' : ''}`,
          r.stale ? 'stale' : (metric === 'temperature' && (r.value ?? 0) >= 27) || (metric === 'co2' && (r.value ?? 0) >= 950) ? 'warning' : 'normal'
        ));
        return {
          answer: `${buildingId ? `${buildingId}座` : '全园区'}${label}${order === 'desc' ? '最高' : '最低'}的是 ${leader.info.roomName ?? leader.info.name}（${leader.info.buildingId}座 ${floorLabel(leader.info.floorIdx)}），当前读数 ${leader.value}${unit}。`,
          toolCalls: [{ tool: name, args }],
          items,
          deepLink: formatDeepLink({ buildingId: leader.info.buildingId, floorIdx: leader.info.floorIdx, roomId: leader.info.roomId, assetId: leader.info.id })
        };
      }

      case 'navigate': {
        const assetId = typeof args.assetId === 'string' ? args.assetId : undefined;
        const roomId = typeof args.roomId === 'string' ? args.roomId : undefined;
        const buildingId = typeof args.buildingId === 'string' ? args.buildingId.toUpperCase() : undefined;
        const floorIdx = typeof args.floorIdx === 'number' && Number.isInteger(args.floorIdx) ? args.floorIdx : undefined;

        if (assetId && store.assets.has(assetId)) {
          const info = store.assets.get(assetId)!;
          this.host.navigateToAsset(assetId, true);
          const link = formatDeepLink({ buildingId: info.buildingId, floorIdx: info.floorIdx, roomId: info.roomId, assetId });
          return {
            answer: `已定位到资产 ${info.name}（${info.buildingId}座 ${floorLabel(info.floorIdx)}）。`,
            toolCalls: [{ tool: name, args }],
            items: [this.makeAssetItem(info, ASSET_TYPE_NAME[info.type] ?? info.type, 'normal')],
            deepLink: link
          };
        }
        if (roomId) {
          const room = this.host.getRooms().find(r => r.id === roomId);
          if (room) {
            this.host.navigateToRoom(room.buildingId, room.floorIdx, room.id);
            const link = formatDeepLink({ buildingId: room.buildingId, floorIdx: room.floorIdx, roomId: room.id });
            return {
              answer: `已飞向 ${room.buildingId}座 ${floorLabel(room.floorIdx)} · ${room.title}。`,
              toolCalls: [{ tool: name, args }],
              items: [this.makeRoomItem(room)],
              deepLink: link
            };
          }
        }
        if (buildingId && floorIdx !== undefined) {
          this.host.navigateToFloor(buildingId, floorIdx);
          return {
            answer: `已进入 ${buildingId}座 ${floorLabel(floorIdx)}。`,
            toolCalls: [{ tool: name, args }],
            items: [],
            deepLink: formatDeepLink({ buildingId, floorIdx })
          };
        }
        if (buildingId) {
          this.host.navigateToBuilding(buildingId);
          return {
            answer: `已切换到 ${buildingId}座 楼栋视角。`,
            toolCalls: [{ tool: name, args }],
            items: [],
            deepLink: formatDeepLink({ buildingId })
          };
        }
        this.host.navigateToCampus();
        return { answer: '已返回园区总览视角。', toolCalls: [{ tool: name, args }], items: [] };
      }

      case 'set_heatmap': {
        const mode: HeatmapMode = args.mode === 'temperature' || args.mode === 'co2' || args.mode === 'alarm' ? args.mode : 'off';
        this.host.setHeatmap(mode);
        const names: Record<HeatmapMode, string> = { off: '关闭热力图层', temperature: '温度空间热力图', co2: 'CO₂ 浓度热力图', alarm: '告警密度热力图' };
        return {
          answer: mode === 'off' ? '已关闭空间热力图层。' : `已开启「${names[mode]}」，进入楼层即可直观查看各房间着色分布。`,
          toolCalls: [{ tool: name, args: { mode } }],
          items: []
        };
      }

      case 'control_view': {
        const notes: string[] = [];
        if (typeof args.timeOfDay === 'number' && Number.isFinite(args.timeOfDay)) {
          this.host.setTimeOfDay(args.timeOfDay);
          notes.push(`场景时间已切至 ${String(Math.floor(args.timeOfDay)).padStart(2, '0')}:00`);
        }
        if (args.exitReplay) {
          this.host.exitReplay?.();
          notes.push('已退出回放，恢复实时状态');
        } else if (typeof args.timelineOpen === 'boolean') {
          this.host.toggleTimeline?.(args.timelineOpen);
          notes.push(args.timelineOpen ? '已打开 4D 时间轴回放栏' : '已收起 4D 时间轴回放栏');
        }
        return {
          answer: notes.length ? notes.join('；') + '。' : '未识别到视图切换参数。',
          toolCalls: [{ tool: name, args }],
          items: []
        };
      }

      default:
        return { answer: `未知工具：${name}`, toolCalls: [], items: [] };
    }
  }

  async ask(prompt: string): Promise<CopilotResponse> {
    const query = prompt.trim();
    if (!query) {
      return this.executeTool('summarize_campus');
    }
    if (this.endpoint) {
      try {
        const remote = await this.askRemoteEndpoint(query, this.endpoint);
        if (remote) return remote;
      } catch {
        // Fallback seamlessly to deterministic local spatial engine.
      }
    }
    return this.interpretLocal(query);
  }

  private interpretLocal(query: string): CopilotResponse {
    const low = query.toLowerCase();
    const buildingId = extractBuildingId(query);
    const floorIdx = extractFloorIdx(query);

    // 1. Direct Asset ID mention
    const assetMatch = query.match(/\b([A-D](?:-F\d+-[A-Z0-9-]+|-EL\d+))\b/i);
    if (assetMatch) {
      const id = assetMatch[1].toUpperCase();
      if (this.host.store.assets.has(id)) {
        return this.executeTool('navigate', { assetId: id });
      }
    }

    // 2. Heatmap commands
    if (/热力图|heatmap/.test(low)) {
      if (/关|隐藏|取消|off|close/.test(low)) return this.executeTool('set_heatmap', { mode: 'off' });
      if (/co2|co₂|二氧化碳/.test(low)) return this.executeTool('set_heatmap', { mode: 'co2' });
      if (/告警|报警|异常|alarm/.test(low)) return this.executeTool('set_heatmap', { mode: 'alarm' });
      return this.executeTool('set_heatmap', { mode: 'temperature' });
    }

    // 3. Time-of-day & 4D Timeline commands
    if (/夜景|晚上|黑夜|night/.test(low)) return this.executeTool('control_view', { timeOfDay: 21 });
    if (/日间|白天|早晨|daytime/.test(low)) return this.executeTool('control_view', { timeOfDay: 10 });
    if (/返回实时|退出回放|恢复实时|live/.test(low)) return this.executeTool('control_view', { exitReplay: true });
    if (/回放|时间轴|历史|timeline|replay/.test(low)) return this.executeTool('control_view', { timelineOpen: true });

    // 4. Stale / expired sensor freshness
    if (/过期|失真|未同步|stale/.test(low)) {
      return this.executeTool('query_sensors', { onlyStale: true, buildingId });
    }

    // 5. Sensor rankings (temperature / CO2 / humidity)
    if (/温度|最热|最冷|升温|temp|co2|co₂|二氧化碳|湿度|humidity/.test(low)) {
      const metric = /co2|co₂|二氧化碳/.test(low) ? 'co2' : /湿度|humidity/.test(low) ? 'humidity' : 'temperature';
      const order = /最低|最冷|最小|lowest|min/.test(low) ? 'asc' : 'desc';
      const res = this.executeTool('query_sensors', { metric, order, buildingId });
      if (/飞|定位|跳|高亮|查看|去|go|focus/.test(low) && res.items[0]) {
        res.items[0].run();
      }
      return res;
    }

    // 6. Abnormal / alarm / offline queries
    if (/告警|报警|异常|故障|离线|alarm|warning|offline/.test(low)) {
      const res = this.executeTool('query_abnormal', { buildingId });
      if (/飞|定位|跳|去|go|focus/.test(low) && res.items[0]) {
        res.items[0].run();
      }
      return res;
    }

    // 7. Return to campus overview
    if (/园区总览|回到园区|返回总览|全局视角|campus/.test(low)) {
      return this.executeTool('navigate', {});
    }

    // 8. Room title match (e.g. "机房", "报告厅", "咖啡", "指挥厅")
    const matchedRoom = this.host.getRooms().find(r =>
      (!buildingId || r.buildingId === buildingId) &&
      (floorIdx === undefined || r.floorIdx === floorIdx) &&
      (query.includes(r.title) || r.id.toLowerCase() === low)
    );
    if (matchedRoom) {
      return this.executeTool('navigate', { roomId: matchedRoom.id });
    }

    // 9. Building / floor navigation
    if (buildingId) {
      return this.executeTool('navigate', { buildingId, ...(floorIdx !== undefined ? { floorIdx } : {}) });
    }

    // 10. Fuzzy room search fallback
    const tokens = low.split(/\s+/).filter(Boolean);
    const fuzzyRooms = this.host.getRooms().filter(r => tokens.some(t => t.length >= 2 && r.title.toLowerCase().includes(t)));
    if (fuzzyRooms.length) {
      const items = fuzzyRooms.slice(0, 6).map(r => this.makeRoomItem(r));
      return {
        answer: `找到 ${fuzzyRooms.length} 个匹配空间，点击即可飞向对应房间：`,
        toolCalls: [{ tool: 'navigate', args: { roomId: fuzzyRooms[0].id } }],
        items
      };
    }

    // 11. Default: campus summary
    return this.executeTool('summarize_campus');
  }

  private async askRemoteEndpoint(query: string, cfg: CopilotEndpointConfig): Promise<CopilotResponse | null> {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: '你是智谷科创园三维数字孪生空间副驾驶。请优先调用工具获取实时数据并定位空间，回答简洁准确。' },
          { role: 'user', content: query }
        ],
        tools: COPILOT_TOOLS.map(t => ({ type: 'function', function: t })),
        tool_choice: 'auto'
      })
    });
    if (!res.ok) return null;
    const data = await res.json() as {
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) return null;
    const calls = msg.tool_calls ?? [];
    if (calls.length) {
      const mergedItems: CopilotActionItem[] = [];
      const executed: { tool: string; args: Record<string, unknown> }[] = [];
      const answers: string[] = [];
      let deepLink: string | undefined;
      for (const call of calls) {
        const fnName = call.function?.name;
        if (!fnName) continue;
        let parsedArgs: Record<string, unknown> = {};
        try { parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) as Record<string, unknown> : {}; } catch { /* ignore */ }
        const out = this.executeTool(fnName, parsedArgs);
        executed.push(...out.toolCalls);
        mergedItems.push(...out.items);
        if (out.answer) answers.push(out.answer);
        if (!deepLink && out.deepLink) deepLink = out.deepLink;
      }
      return {
        answer: msg.content?.trim() || answers.join('\n'),
        toolCalls: executed,
        items: mergedItems.slice(0, 8),
        ...(deepLink ? { deepLink } : {})
      };
    }
    return msg.content ? { answer: msg.content.trim(), toolCalls: [], items: [] } : null;
  }

  private makeAssetItem(info: AssetInfo, badge: string, severity: CopilotActionItem['severity']): CopilotActionItem {
    const deepLink = formatDeepLink({ buildingId: info.buildingId, floorIdx: info.floorIdx, roomId: info.roomId, assetId: info.id });
    return {
      id: info.id,
      label: info.name,
      detail: `${info.buildingId}座 ${floorLabel(info.floorIdx)}${info.roomName ? ` · ${info.roomName}` : ''} · ${info.id}`,
      badge,
      severity,
      deepLink,
      run: () => this.host.navigateToAsset(info.id, true)
    };
  }

  private makeRoomItem(room: SearchRoomItem): CopilotActionItem {
    const deepLink = formatDeepLink({ buildingId: room.buildingId, floorIdx: room.floorIdx, roomId: room.id });
    return {
      id: room.id,
      label: room.title,
      detail: `${room.buildingName} · ${floorLabel(room.floorIdx)} · ${room.id}`,
      badge: '房间',
      severity: 'normal',
      deepLink,
      run: () => this.host.navigateToRoom(room.buildingId, room.floorIdx, room.id)
    };
  }
}

export type CopilotAssetTypeFilter = AssetType;
