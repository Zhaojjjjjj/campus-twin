import { maxModelValues, modelBounds, type ImportedModel } from '../../shared/space-model.mjs';
import { calibrateModel } from '../../shared/model-calibration.mjs';
import type { BuildingCfg } from '../config/campus';

const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');
async function sha256(buffer: ArrayBuffer) {
  return hex(await crypto.subtle.digest('SHA-256', buffer));
}
async function geometrySha256(model: ImportedModel) {
  const buffer = new ArrayBuffer((model.lines.length + model.faces.length) * 8);
  const values = new Float64Array(buffer);
  values.set(model.lines);
  values.set(model.faces, model.lines.length);
  return sha256(buffer);
}

function read(file: File, floor: number | null, unit: number): Promise<ImportedModel> {
  if (!/\.(ifc|dxf)$/i.test(file.name)) throw new Error('请选择 .dxf 或 .ifc 文件');
  if (file.size > 12 * 1024 * 1024) throw new Error('单文件上限为 12 MiB，请按楼栋或楼层导出');
  if (!file.size || file.name.length > 180 || /[<>\x00-\x1f]/.test(file.name))
    throw new Error('文件为空或名称无效');
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      window.clearTimeout(timer);
      worker.terminate();
    };
    const timer = window.setTimeout(() => {
      finish();
      reject(new Error('解析超时，请简化文件后重试'));
    }, 45000);
    worker.onmessage = ({ data }) => {
      finish();
      if (data.error) reject(new Error(data.error));
      else resolve(data.model);
    };
    worker.onerror = () => {
      finish();
      reject(new Error('模型读取失败，请检查文件后重试'));
    };
    worker.postMessage({ file, floor, unit });
  });
}
export function importPanel(
  root: HTMLElement,
  current: () => BuildingCfg,
  selectedFloor: () => number,
  changed: () => void,
  work: (action: () => Promise<void>) => Promise<void>,
  preview: (floor: number | null) => Promise<void>,
) {
  const file = root.querySelector<HTMLInputElement>('[type=file]')!;
  const target = root.querySelector<HTMLSelectElement>('[data-target]')!;
  const units = root.querySelector<HTMLSelectElement>('[data-unit]')!;
  const details = root.querySelector<HTMLElement>('[data-imports]')!;
  const status = root.querySelector<HTMLElement>('[role=status]')!;
  const refresh = () => {
    details.replaceChildren();
    for (const model of current().imports ?? []) {
      const row = document.createElement('div');
      row.className = 'import-record';
      const caption = document.createElement('strong');
      caption.textContent =
        (model.floor === null ? '整栋外观' : model.floor + 1 + 'F 参考层') + ' · ' + model.fileName;
      const { min, max } = modelBounds(model);
      const metres = (k: number) => (max[k] - min[k]).toLocaleString('zh-CN', { maximumFractionDigits: 3 });
      const stats = document.createElement('p');
      stats.textContent =
        '宽 ' +
        metres(0) +
        ' × 深 ' +
        metres(2) +
        ' × 高 ' +
        metres(1) +
        ' 米 · ' +
        model.lines.length / 6 +
        ' 条线段 · ' +
        model.faces.length / 9 +
        ' 个三角面';
      if (model.format === 'IFC') stats.textContent += model.components
        ? ' · ' + model.components.length + ' 个可绑定构件' : ' · 重新导入可读取构件编号';
      const provenance = document.createElement('p');
      const calibrationStatus = model.calibration
        ? model.calibration.actor
          ? `实测校准状态：计算配准 · ${model.calibration.actor} · ${new Date(model.calibration.at).toLocaleString('zh-CN', { hour12: false })} · RMS ${model.calibration.rms.toFixed(3)} 米 · 最大残差 ${model.calibration.maxResidual.toFixed(3)} 米 · ${model.calibration.withinTolerance ? '在容差内' : '超出容差'}；待现场核验。`
          : `实测校准状态：计算配准（保存草稿后由服务端签认）；RMS ${model.calibration.rms.toFixed(3)} 米 · 最大残差 ${model.calibration.maxResidual.toFixed(3)} 米 · ${model.calibration.withinTolerance ? '在容差内' : '超出容差'}；待现场核验。`
        : '实测校准状态：未记录。';
      const sourceStatus = model.provenance
        ? `来源：${model.provenance.fileName} · ${(model.provenance.size / 1024).toFixed(1)} KiB · SHA-256 ${model.provenance.sha256.slice(0, 12)}… · 单位 ${model.provenance.unitScale} 米/源单位 · 轴映射 ${model.provenance.axisMapping} · 几何指纹 ${model.provenance.geometrySha256.slice(0, 12)}…。`
        : '来源记录：旧版导入未记录文件哈希，重新导入后可核对。';
      provenance.textContent = [
        sourceStatus,
        '自动归一化：每个文件独立按自身几何范围居中、底部对齐。',
        model.placement
          ? '定位状态：已人工调整；未由控制点验证。'
          : '定位状态：默认未与其他文件或现场校准。',
        calibrationStatus,
        '范围检查仅检查本文件是否超出楼栋或楼层尺寸范围，不证明跨文件配准。',
      ].join(' ');
      row.append(caption, stats, provenance);
      if (model.warnings.length) {
        const info = document.createElement('details'),
          label = document.createElement('summary');
        label.textContent = '导入提示（' + model.warnings.length + '）';
        info.append(label);
        const warnings = document.createElement('ul');
        for (const w of model.warnings) {
          const item = document.createElement('li');
          item.textContent = w;
          warnings.append(item);
        }
        info.append(warnings);
        row.append(info);
      }
      const actions = document.createElement('div');
      actions.className = 'actions';
      const rotate = document.createElement('button'),
        remove = document.createElement('button');
      rotate.textContent = '旋转 90°';
      remove.textContent = '移除模型';
      const placement = {
        x: model.placement?.x ?? 0,
        z: model.placement?.z ?? 0,
        angle: model.placement?.angle ?? 0,
        elevation: model.placement?.elevation ?? 0,
      };
      const applyPlacement = (next: typeof placement) => {
        const { elevation: nextElevation, ...flat } = next;
        model.placement = nextElevation ? { ...flat, elevation: nextElevation } : flat;
        delete model.calibration;
        changed();
        refresh();
        status.textContent = '模型定位已更新。';
        if (model.floor === null || model.floor < current().floors) void work(() => preview(model.floor));
      };
      rotate.onclick = () => applyPlacement({ ...placement, angle: (placement.angle + 90) % 360 });
      const adjust = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '平面定位';
      const form = document.createElement('form');
      form.className = 'fields';
      const field = (label: string, value: number, limit: number) => {
        const wrapper = document.createElement('label'),
          input = document.createElement('input');
        input.type = 'number';
        input.step = 'any';
        input.min = String(-limit);
        input.max = String(limit);
        input.value = String(value);
        input.required = true;
        wrapper.textContent = label;
        wrapper.append(input);
        form.append(wrapper);
        return input;
      };
      const x = field('X 偏移（米）', placement.x, 120),
        z = field('Z 偏移（米）', placement.z, 90),
        elevation = field('标高（米）', placement.elevation, 200),
        angle = field('绕竖轴旋转（度）', placement.angle, 360);
      const apply = document.createElement('button');
      apply.textContent = '应用定位';
      form.append(apply);
      form.onsubmit = (e) => {
        e.preventDefault();
        applyPlacement({
          x: x.valueAsNumber,
          z: z.valueAsNumber,
          angle: angle.valueAsNumber,
          elevation: elevation.valueAsNumber,
        });
      };
      adjust.append(summary, form);
      row.append(adjust);
      if (model.provenance) {
        const calibration = document.createElement('details');
        const calibrationSummary = document.createElement('summary');
        calibrationSummary.textContent = '控制点校准';
        const calibrationForm = document.createElement('form');
        calibrationForm.className = 'fields';
        const pointsLabel = document.createElement('label');
        pointsLabel.textContent = '控制点（每行：源X,源Y,源Z => 目标X,目标Y,目标Z）';
        const points = document.createElement('textarea');
        points.rows = 3;
        points.required = true;
        points.value = model.calibration
          ? model.calibration.points
              .map((point) => point.source.join(',') + ' => ' + point.target.join(','))
              .join('\n')
          : '';
        pointsLabel.append(points);
        const toleranceLabel = document.createElement('label');
        toleranceLabel.textContent = '容差（米）';
        const tolerance = document.createElement('input');
        tolerance.type = 'number';
        tolerance.step = 'any';
        tolerance.min = '0.000001';
        tolerance.required = true;
        tolerance.value = String(model.calibration?.tolerance ?? 0.02);
        toleranceLabel.append(tolerance);
        const run = document.createElement('button');
        run.textContent = '计算并应用校准';
        calibrationForm.append(pointsLabel, toleranceLabel, run);
        calibrationForm.onsubmit = (event) => {
          event.preventDefault();
          try {
            const parsed = points.value
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => {
                const sides = line.split(/=>|->/);
                if (sides.length !== 2) throw new Error('每行须使用 => 分隔源坐标和目标坐标');
                const [source, target] = sides.map((side) => {
                  const values = side.split(',').map((value) => Number(value.trim()));
                  if (values.length !== 3 || !values.every(Number.isFinite))
                    throw new Error('控制点坐标须为三个数字');
                  return values as [number, number, number];
                });
                return { source, target };
              });
            const fit = calibrateModel(parsed, tolerance.valueAsNumber);
            model.placement = { ...fit.placement };
            model.calibration = {
              points: parsed,
              tolerance: tolerance.valueAsNumber,
              ...fit,
              withinTolerance: fit.withinTolerance === true,
              fileSha256: model.provenance!.sha256,
              geometrySha256: model.provenance!.geometrySha256,
              actor: '',
              at: 0,
            };
            changed();
            refresh();
            status.textContent = '校准已计算，保存草稿后由服务端复算并签认。';
          } catch (error) {
            status.textContent = (error as Error).message;
          }
        };
        calibration.append(calibrationSummary, calibrationForm);
        row.append(calibration);
      }
      remove.onclick = () => {
        const b = current();
        b.imports = b.imports?.filter((m) => m !== model);
        if (!b.imports?.length) delete b.imports;
        changed();
        refresh();
        status.textContent = '模型已从当前编辑中移除。';
      };
      actions.append(rotate, remove);
      row.append(actions);
      details.append(row);
    }
  };
  file.onchange = () => {
    const input = file.files?.[0];
    file.value = '';
    if (!input) return;
    const floor = target.value === 'floor' ? selectedFloor() : null;
    void work(async () => {
      status.textContent = '正在解析 ' + input.name + '…';
      try {
        const model = await read(input, floor, Number(units.value)),
          b = current();
        model.provenance = {
          sha256: await sha256(await input.arrayBuffer()),
          size: input.size,
          fileName: input.name,
          format: model.format,
          unitScale: model.unitScale!,
          axisMapping: 'X→X · Y→-Z · Z→Y',
          normalizedOrigin: model.normalizedOrigin!,
          geometrySha256: await geometrySha256(model),
        };
        const models = [...(b.imports ?? []).filter((m) => m.floor !== floor), model];
        if (models.reduce((n, m) => n + m.lines.length + m.faces.length, 0) > maxModelValues)
          throw new Error('楼栋导入几何总量超限，请简化后重试');
        b.imports = models;
        changed();
        refresh();
        status.textContent = '导入成功，核对预览和尺寸后可保存草稿。';
      } catch (e) {
        status.textContent = (e as Error).message;
        throw e;
      }
      await preview(floor);
    });
  };
  return () => {
    refresh();
    status.textContent = '';
  };
}
