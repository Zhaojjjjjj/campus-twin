/**
 * 远程数据源适配器（预留接口）。
 *
 * WebSocket 模式 —— 服务端推送的消息即 TwinEvent JSON：
 *   { "kind": "state", "id": "A-F3-L12", "state": { "on": false } }
 *   { "kind": "elevator", "tel": { "id": "A-EL1", "y": 8.1, "floor": 3, ... } }
 *   { "kind": "alarm", "on": true }
 * 客户端命令以 JSON 发送：{ "type": "light.toggle", "id": "A-F3-L12" }
 *
 * REST 模式 —— 周期性拉取快照：
 *   GET  {restUrl}/snapshot → { "states": { "<assetId>": { ...AssetState } } }
 *   POST {restUrl}/command  → body: TwinCommand JSON
 */
import { store } from './store';
import type { TwinCommand, TwinEvent, TwinSource } from './types';

export class WsTwinSource implements TwinSource {
  readonly label: string;
  private ws: WebSocket | null = null;
  private cb: ((e: TwinEvent) => void) | null = null;

  constructor(private url: string) {
    this.label = `WebSocket ${url}`;
  }

  onEvent(cb: (e: TwinEvent) => void): void {
    this.cb = cb;
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    this.ws?.close();
    this.ws = null;
  }

  command(c: TwinCommand): void {
    this.ws?.send(JSON.stringify(c));
  }

  injectAlarm(on: boolean): void {
    this.command({ type: 'alarm.drill', on });
  }

  private connect(): void {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data as string) as TwinEvent;
        this.cb?.(e);
      } catch {
        console.warn('非法孪生事件', ev.data);
      }
    };
    this.ws.onclose = () => setTimeout(() => this.connect(), 3000);
    this.ws.onerror = () => this.ws?.close();
  }
}

export class RestTwinSource implements TwinSource {
  readonly label: string;
  private timer: ReturnType<typeof setInterval> | null = null;
  private cb: ((e: TwinEvent) => void) | null = null;

  constructor(
    private baseUrl: string,
    private pollMs = 3000
  ) {
    this.label = `REST ${baseUrl}`;
  }

  onEvent(cb: (e: TwinEvent) => void): void {
    this.cb = cb;
  }

  start(): void {
    const poll = async () => {
      try {
        const r = await fetch(`${this.baseUrl}/snapshot`);
        const j = (await r.json()) as { states: Record<string, unknown> };
        for (const [id, state] of Object.entries(j.states ?? {})) {
          this.cb?.({
            kind: 'state',
            id,
            state: state as Record<string, never>
          });
        }
      } catch (err) {
        console.warn('REST 拉取失败', err);
      }
    };
    void poll();
    this.timer = setInterval(poll, this.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  command(c: TwinCommand): void {
    void fetch(`${this.baseUrl}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(c)
    });
  }

  injectAlarm(on: boolean): void {
    this.command({ type: 'alarm.drill', on });
  }
}
