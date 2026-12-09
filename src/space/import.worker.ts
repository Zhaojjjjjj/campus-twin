import { parseDxf } from './dxf';
import { parseIfc } from './ifc';

self.onmessage = async ({ data }: MessageEvent<{ file: File; floor: number | null; unit: number }>) => {
  try {
    const { file, floor, unit } = data;
    const text = await file.text();
    const format = file.name.toLowerCase().endsWith('.ifc') ? 'IFC' : 'DXF';
    const geometry = format === 'IFC' ? parseIfc(text) : parseDxf(text, unit);
    self.postMessage({ model: geometry.finish(file.name, format, floor) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '模型解析失败' });
  }
};
