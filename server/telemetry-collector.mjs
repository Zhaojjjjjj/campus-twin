const maxBytes = 1_000_000;
export function startTelemetryCollector(store, env = process.env) {
  const url = env.TWIN_TELEMETRY_URL,
    source = env.TWIN_TELEMETRY_SOURCE || 'external';
  const delay = Number(env.TWIN_TELEMETRY_POLL_MS || 5000);
  if (!Number.isSafeInteger(delay) || delay < 1 || delay > 2147483647)
    throw new Error('TWIN_TELEMETRY_POLL_MS 无效');
  const staleAfterMs = env.TWIN_TELEMETRY_STALE_MS === undefined
    ? undefined : Number(env.TWIN_TELEMETRY_STALE_MS);
  if (env.TWIN_TELEMETRY_STALE_MS !== undefined &&
      (!Number.isSafeInteger(staleAfterMs) || staleAfterMs < 1 || staleAfterMs > 2147483647))
    throw new Error('TWIN_TELEMETRY_STALE_MS 无效');
  const health = {
    configured: Boolean(url),
    source,
    ...(staleAfterMs !== undefined ? { staleAfterMs } : {}),
    connected: false,
    lastReceivedAtMs: null,
    lastAcceptedAtMs: null,
    unmapped: 0,
    lastError: null,
    accepted: 0,
    stale: 0,
    invalid: 0
  };
  let stopped = false,
    timer,
    socket,
    controller,
    handshake;
  function schedule(fn) {
    if (!stopped) {
      timer = setTimeout(fn, delay);
      timer.unref();
    }
  }
  function consume(input) {
    const states = input?.states;
    const samples =
      input?.kind === 'state'
        ? [input]
        : Array.isArray(states)
          ? states
          : states && typeof states === 'object'
            ? Object.entries(states).map(([id, state]) => ({ id, state }))
            : null;
    if (!samples) throw new Error('遥测格式无效');
    if (samples.length > 20000) throw new Error('遥测快照设备条数过多');
    const previousInvalid = health.invalid;
    for (const sample of samples) {
      const result = store.ingest(sample, source);
      health[result.accepted ? 'accepted' : result.reason]++;
      if (result.accepted) { health.lastAcceptedAtMs = Date.now(); if (result.mapped === false) health.unmapped++; }
    }
    health.connected = true;
    health.lastReceivedAtMs = Date.now();
    health.lastError = health.invalid > previousInvalid ? '已忽略无效设备状态' : null;
  }
  async function poll() {
    controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('采集响应 HTTP ' + response.status);
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('快照过大');
        chunks.push(chunk);
      }
      if (!stopped) consume(JSON.parse(Buffer.concat(chunks).toString()));
    } catch {
      if (!stopped) {
        health.connected = false;
        health.lastError = '快照读取或保存失败';
      }
    } finally {
      clearTimeout(deadline);
      controller.abort();
      schedule(poll);
    }
  }
  function connect() {
    if (stopped) return;
    const ws = new WebSocket(url);
    socket = ws;
    ws.binaryType = 'arraybuffer';
    function retry() {
      if (stopped || socket !== ws) return;
      clearTimeout(handshake);
      socket = null;
      health.connected = false;
      health.lastError = '连接中断，正在重试';
      ws.close();
      schedule(connect);
    }
    handshake = setTimeout(retry, 15000);
    ws.onopen = () => {
      if (socket === ws) {
        clearTimeout(handshake);
        health.connected = true;
        health.lastError = null;
      }
    };
    ws.onmessage = ({ data }) => {
      if (stopped || socket !== ws) return;
      try {
        if ((typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength) > maxBytes)
          throw new Error();
        consume(JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString()));
      } catch {
        health.invalid++;
        health.lastError = '消息读取或保存失败';
      }
    };
    ws.onclose = ws.onerror = retry;
  }
  if (url) {
    const protocol = new URL(url).protocol;
    if (['http:', 'https:'].includes(protocol)) void poll();
    else if (['ws:', 'wss:'].includes(protocol)) connect();
    else throw new Error('采集地址须使用 HTTP(S) 或 WS(S)');
  }
  return {
    status: () => ({ ...health }),
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(handshake);
      controller?.abort();
      socket?.close();
    }
  };
}
