/** Photo-to-Floor Drawer UI: capture/upload 1..4 real interior photos, review/tweak palette & rooms, apply live 3D rebuild, export IR, or reset to default. */
import type { BuildingCfg } from '../config/campus';
import type { FloorProgram, InteriorPalette, RoomKind } from '../world/interior-plan';
import {
  analyzePhotosForFloor,
  hexToCss,
  loadVisionEndpoint,
  parseColorHex,
  ROOM_KIND_OPTIONS,
  saveVisionEndpoint,
  type PhotoFloorDraft,
  type VisionEndpointConfig
} from '../world/photo-floor';
import { floorLabel } from '../data/types';
import { icon } from './icons';

export interface PhotoFloorContext {
  building: BuildingCfg;
  floorIdx: number;
  currentProgram: FloorProgram;
  isCustom: boolean;
}

export interface PhotoFloorCallbacks {
  getContext(): PhotoFloorContext | null;
  onApply(buildingId: string, floorIdx: number, program: FloorProgram): void;
  onReset(buildingId: string, floorIdx: number): void;
  onExportIR(): void;
  onOpenChange?(open: boolean): void;
}

export interface PhotoFloorOverlay {
  readonly isOpen: boolean;
  open(): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  analyzeFiles(files: readonly Blob[]): Promise<PhotoFloorDraft | null>;
  dispose(): void;
}

const PALETTE_LABELS: ReadonlyArray<{ key: keyof InteriorPalette; label: string }> = [
  { key: 'wall', label: '墙面' },
  { key: 'floor', label: '地面' },
  { key: 'timber', label: '木饰面' },
  { key: 'fabric', label: '织物' },
  { key: 'accent', label: '点缀' }
];

const cloneProgram = (p: FloorProgram): FloorProgram => ({
  title: p.title,
  brief: p.brief,
  palette: { ...p.palette },
  spine: p.spine,
  north: p.north.map(r => ({ ...r })),
  south: p.south.map(r => ({ ...r })),
  ...(p.anchor ? { anchor: { ...p.anchor } } : {})
});

export function createPhotoFloorOverlay(root: HTMLElement, cb: PhotoFloorCallbacks): PhotoFloorOverlay {
  const panel = document.createElement('section');
  panel.id = 'photo-floor-panel';
  panel.className = 'panel photo-floor-panel';
  panel.setAttribute('aria-label', '拍照生成本层');
  panel.hidden = true;

  panel.innerHTML = `
    <div class="photo-head">
      <div class="photo-title">
        ${icon('camera')}
        <div>
          <strong>拍照生成本层</strong>
          <span id="photo-floor-target">进入楼层后可用</span>
        </div>
      </div>
      <button type="button" class="icon-btn photo-close" aria-label="关闭拍照生成面板">${icon('close')}</button>
    </div>

    <div class="photo-body">
      <div class="photo-dropzone" id="photo-dropzone">
        <input id="photo-floor-input" type="file" accept="image/*" capture="environment" multiple class="sr-only" />
        <label for="photo-floor-input" class="photo-upload-label">
          ${icon('camera')}
          <span><strong>拍摄或选择 1–4 张室内实景照</strong><small>支持手机拍照、点击选图或直接拖拽图片到此区域</small></span>
        </label>
        <div class="photo-thumbs" id="photo-thumbs" hidden></div>
      </div>

      <p class="photo-status" id="photo-status" role="status">上传实景照后将自动提取材质色卡与房间布局，也可直接下方微调当前楼层。</p>

      <div class="photo-section">
        <label class="photo-field">
          <span>楼层主题</span>
          <input type="text" id="photo-floor-title" class="photo-input" maxlength="48" />
        </label>
      </div>

      <div class="photo-section">
        <div class="photo-section-head"><h3>材质色卡</h3><span class="photo-hint">点击色块可微调</span></div>
        <div class="photo-palette" id="photo-palette"></div>
      </div>

      <div class="photo-section">
        <div class="photo-section-head">
          <h3>北翼房间</h3>
          <button type="button" class="photo-mini-btn" data-add-wing="north">+ 添加</button>
        </div>
        <div class="photo-rooms" id="photo-rooms-north"></div>
      </div>

      <div class="photo-section">
        <div class="photo-section-head">
          <h3>南翼房间</h3>
          <button type="button" class="photo-mini-btn" data-add-wing="south">+ 添加</button>
        </div>
        <div class="photo-rooms" id="photo-rooms-south"></div>
      </div>

      <details class="photo-api-details" id="photo-api-details">
        <summary>视觉大模型 API 设置（可选，不填则纯离线识别）</summary>
        <div class="photo-api-grid">
          <label class="photo-field">
            <span>接口格式</span>
            <select id="photo-api-provider">
              <option value="openai-compatible">OpenAI 兼容（/v1/chat/completions）</option>
              <option value="gemini">Google Gemini REST</option>
            </select>
          </label>
          <label class="photo-field">
            <span>Endpoint URL</span>
            <input type="url" id="photo-api-url" class="photo-input" placeholder="https://api.openai.com/v1/chat/completions" />
          </label>
          <label class="photo-field">
            <span>模型名称</span>
            <input type="text" id="photo-api-model" class="photo-input" placeholder="gpt-4o-mini / gemini-2.5-flash" />
          </label>
          <label class="photo-field">
            <span>API Key（仅保存在当前浏览器）</span>
            <input type="password" id="photo-api-key" class="photo-input" placeholder="sk-..." autocomplete="off" />
          </label>
          <div class="photo-api-actions">
            <button type="button" id="btn-photo-api-save" class="btn">保存配置</button>
            <button type="button" id="btn-photo-api-clear" class="btn">清除</button>
          </div>
        </div>
      </details>
    </div>

    <div class="photo-foot">
      <button type="button" id="btn-photo-apply" class="btn primary">应用到本层</button>
      <button type="button" id="btn-photo-export" class="btn">导出 IR</button>
      <button type="button" id="btn-photo-reset" class="btn">还原默认</button>
    </div>
  `;
  root.appendChild(panel);

  const $ = <T extends HTMLElement>(sel: string) => panel.querySelector<T>(sel)!;
  const targetEl = $('#photo-floor-target');
  const closeBtn = $<HTMLButtonElement>('.photo-close');
  const dropzone = $('#photo-dropzone');
  const fileInput = $<HTMLInputElement>('#photo-floor-input');
  const thumbsEl = $('#photo-thumbs');
  const statusEl = $('#photo-status');
  const titleInput = $<HTMLInputElement>('#photo-floor-title');
  const paletteEl = $('#photo-palette');
  const northEl = $('#photo-rooms-north');
  const southEl = $('#photo-rooms-south');
  const apiProvider = $<HTMLSelectElement>('#photo-api-provider');
  const apiUrl = $<HTMLInputElement>('#photo-api-url');
  const apiModel = $<HTMLInputElement>('#photo-api-model');
  const apiKey = $<HTMLInputElement>('#photo-api-key');
  const apiSaveBtn = $<HTMLButtonElement>('#btn-photo-api-save');
  const apiClearBtn = $<HTMLButtonElement>('#btn-photo-api-clear');
  const applyBtn = $<HTMLButtonElement>('#btn-photo-apply');
  const exportBtn = $<HTMLButtonElement>('#btn-photo-export');
  const resetBtn = $<HTMLButtonElement>('#btn-photo-reset');

  let openState = false;
  let opener: HTMLElement | null = null;
  let draftProgram: FloorProgram | null = null;
  let selectedFiles: Array<{ file: Blob; url: string }> = [];
  let endpointConfig: VisionEndpointConfig | null = loadVisionEndpoint();
  let busy = false;

  const syncApiInputs = () => {
    apiProvider.value = endpointConfig?.provider ?? 'openai-compatible';
    apiUrl.value = endpointConfig?.url ?? '';
    apiModel.value = endpointConfig?.model ?? '';
    apiKey.value = endpointConfig?.apiKey ?? '';
  };
  syncApiInputs();

  const revokeUrls = () => {
    for (const entry of selectedFiles) URL.revokeObjectURL(entry.url);
    selectedFiles = [];
  };

  const renderThumbs = () => {
    thumbsEl.replaceChildren();
    thumbsEl.hidden = selectedFiles.length === 0;
    selectedFiles.forEach((entry, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'photo-thumb';
      const img = document.createElement('img');
      img.src = entry.url;
      img.alt = `已选实景照片 ${idx + 1}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'photo-thumb-remove';
      rm.setAttribute('aria-label', `移除第 ${idx + 1} 张照片`);
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        URL.revokeObjectURL(entry.url);
        selectedFiles.splice(idx, 1);
        renderThumbs();
        if (selectedFiles.length) void runAnalysis();
      });
      wrap.append(img, rm);
      thumbsEl.appendChild(wrap);
    });
  };

  const renderPalette = () => {
    paletteEl.replaceChildren();
    if (!draftProgram) return;
    for (const item of PALETTE_LABELS) {
      const label = document.createElement('label');
      label.className = 'photo-swatch';
      const input = document.createElement('input');
      input.type = 'color';
      input.value = hexToCss(draftProgram.palette[item.key]);
      input.setAttribute('aria-label', `${item.label}颜色`);
      input.addEventListener('input', () => {
        const parsed = parseColorHex(input.value);
        if (parsed !== undefined && draftProgram) draftProgram.palette[item.key] = parsed;
      });
      const text = document.createElement('span');
      text.textContent = item.label;
      label.append(input, text);
      paletteEl.appendChild(label);
    }
  };

  const renderWing = (container: HTMLElement, wing: 'north' | 'south') => {
    container.replaceChildren();
    if (!draftProgram) return;
    const list = draftProgram[wing];
    list.forEach((room, idx) => {
      const row = document.createElement('div');
      row.className = 'photo-room-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.className = 'photo-input photo-room-name';
      nameInput.value = room.title;
      nameInput.maxLength = 24;
      nameInput.setAttribute('aria-label', '房间名称');
      nameInput.addEventListener('input', () => { room.title = nameInput.value.trim() || room.title; });

      const kindSelect = document.createElement('select');
      kindSelect.className = 'photo-room-kind';
      kindSelect.setAttribute('aria-label', '空间类型');
      for (const opt of ROOM_KIND_OPTIONS) kindSelect.add(new Option(opt.label, opt.kind));
      kindSelect.value = room.kind;
      kindSelect.addEventListener('change', () => { room.kind = kindSelect.value as RoomKind; });

      const weightInput = document.createElement('input');
      weightInput.type = 'number';
      weightInput.className = 'photo-input photo-room-weight';
      weightInput.min = '0.6';
      weightInput.max = '3.0';
      weightInput.step = '0.1';
      weightInput.value = String(room.weight);
      weightInput.title = '面积占比权重';
      weightInput.setAttribute('aria-label', '占比权重');
      weightInput.addEventListener('change', () => {
        const v = Number(weightInput.value);
        if (Number.isFinite(v) && v >= 0.6 && v <= 3.0) room.weight = Number(v.toFixed(1));
        else weightInput.value = String(room.weight);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn photo-room-del';
      delBtn.setAttribute('aria-label', '删除房间');
      delBtn.disabled = list.length <= 1;
      delBtn.innerHTML = icon('close');
      delBtn.addEventListener('click', () => {
        if (list.length <= 1) return;
        list.splice(idx, 1);
        renderWing(container, wing);
      });

      row.append(nameInput, kindSelect, weightInput, delBtn);
      container.appendChild(row);
    });
  };

  const renderDraft = () => {
    const ctx = cb.getContext();
    if (!ctx) return;
    targetEl.textContent = `${ctx.building.name} · ${floorLabel(ctx.floorIdx)}${ctx.isCustom ? '（已自定义）' : ''}`;
    resetBtn.disabled = !ctx.isCustom;
    if (!draftProgram) draftProgram = cloneProgram(ctx.currentProgram);
    titleInput.value = draftProgram.title;
    renderPalette();
    renderWing(northEl, 'north');
    renderWing(southEl, 'south');
  };

  async function runAnalysis(): Promise<PhotoFloorDraft | null> {
    const ctx = cb.getContext();
    if (!ctx || selectedFiles.length === 0) return null;
    busy = true;
    applyBtn.disabled = true;
    statusEl.textContent = endpointConfig?.url && endpointConfig?.apiKey
      ? `正在通过视觉模型分析 ${selectedFiles.length} 张实景照…`
      : `正在离线分析 ${selectedFiles.length} 张实景照的色彩与空间特征…`;
    try {
      const draft = await analyzePhotosForFloor(
        selectedFiles.map(s => s.file),
        ctx.building,
        ctx.floorIdx,
        endpointConfig
      );
      draftProgram = cloneProgram(draft.program);
      statusEl.textContent = draft.confidenceNote;
      renderDraft();
      return draft;
    } catch {
      statusEl.textContent = '图片解析失败，请更换常见 JPG/PNG/WebP 格式照片重试。';
      return null;
    } finally {
      busy = false;
      applyBtn.disabled = false;
    }
  }

  async function addFiles(files: readonly Blob[]): Promise<PhotoFloorDraft | null> {
    const valid = files.filter(f => !('type' in f) || !f.type || f.type.startsWith('image/'));
    if (!valid.length) return null;
    for (const file of valid) {
      if (selectedFiles.length >= 4) {
        const oldest = selectedFiles.shift();
        if (oldest) URL.revokeObjectURL(oldest.url);
      }
      selectedFiles.push({ file, url: URL.createObjectURL(file) });
    }
    renderThumbs();
    return runAnalysis();
  }

  const onFileChange = () => {
    const list = fileInput.files ? Array.from(fileInput.files) : [];
    fileInput.value = '';
    if (list.length) void addFiles(list);
  };
  const onDragOver = (event: DragEvent) => {
    event.preventDefault();
    dropzone.classList.add('is-dragover');
  };
  const onDragLeave = () => dropzone.classList.remove('is-dragover');
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragover');
    const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
    if (files.length) void addFiles(files);
  };

  const onAddWingClick = (event: Event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-add-wing]') : null;
    const wing = btn?.dataset.addWing as 'north' | 'south' | undefined;
    if (!wing || !draftProgram || draftProgram[wing].length >= 5) return;
    draftProgram[wing].push({ kind: 'work', title: `新增空间 ${draftProgram[wing].length + 1}`, weight: 1.2 });
    renderWing(wing === 'north' ? northEl : southEl, wing);
  };

  const onTitleInput = () => {
    if (draftProgram) draftProgram.title = titleInput.value.trim() || '实景定制楼层';
  };

  const onApply = () => {
    const ctx = cb.getContext();
    if (!ctx || !draftProgram || busy) return;
    draftProgram.title = titleInput.value.trim() || draftProgram.title;
    draftProgram.brief = [...draftProgram.north.slice(0, 2), ...draftProgram.south.slice(0, 2)].map(r => r.title).join(' / ');
    cb.onApply(ctx.building.id, ctx.floorIdx, cloneProgram(draftProgram));
    statusEl.textContent = `已实时重建 ${ctx.building.id}座 ${floorLabel(ctx.floorIdx)} 三维楼层并保存到本地。`;
    renderDraft();
  };

  const onReset = () => {
    const ctx = cb.getContext();
    if (!ctx) return;
    cb.onReset(ctx.building.id, ctx.floorIdx);
    const updated = cb.getContext();
    draftProgram = updated ? cloneProgram(updated.currentProgram) : null;
    revokeUrls();
    renderThumbs();
    statusEl.textContent = `已还原 ${ctx.building.id}座 ${floorLabel(ctx.floorIdx)} 出厂默认布局。`;
    renderDraft();
  };

  const onExport = () => cb.onExportIR();

  const onApiSave = () => {
    const url = apiUrl.value.trim();
    const key = apiKey.value.trim();
    const model = apiModel.value.trim();
    const provider = apiProvider.value === 'gemini' ? 'gemini' : 'openai-compatible';
    if (!url) {
      statusEl.textContent = '请输入有效的 Endpoint URL。';
      return;
    }
    endpointConfig = { provider, url, apiKey: key, model };
    saveVisionEndpoint(endpointConfig);
    statusEl.textContent = '视觉模型配置已保存在当前浏览器，上传照片时将优先调用。';
  };

  const onApiClear = () => {
    endpointConfig = null;
    saveVisionEndpoint(null);
    syncApiInputs();
    statusEl.textContent = '已清除视觉 API 配置，切换为纯本地离线分析模式。';
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  function open(): void {
    const ctx = cb.getContext();
    if (!ctx) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    draftProgram = cloneProgram(ctx.currentProgram);
    openState = true;
    panel.hidden = false;
    renderDraft();
    cb.onOpenChange?.(true);
    closeBtn.focus();
  }

  function close(restoreFocus = true): void {
    if (!openState) return;
    openState = false;
    panel.hidden = true;
    cb.onOpenChange?.(false);
    if (restoreFocus && opener && opener.isConnected) opener.focus();
    opener = null;
  }

  fileInput.addEventListener('change', onFileChange);
  dropzone.addEventListener('dragover', onDragOver);
  dropzone.addEventListener('dragleave', onDragLeave);
  dropzone.addEventListener('drop', onDrop);
  panel.addEventListener('click', onAddWingClick);
  titleInput.addEventListener('input', onTitleInput);
  applyBtn.addEventListener('click', onApply);
  resetBtn.addEventListener('click', onReset);
  exportBtn.addEventListener('click', onExport);
  apiSaveBtn.addEventListener('click', onApiSave);
  apiClearBtn.addEventListener('click', onApiClear);
  closeBtn.addEventListener('click', () => close(true));
  panel.addEventListener('keydown', onKeyDown);

  return {
    get isOpen() { return openState; },
    open,
    close,
    toggle() { if (openState) close(true); else open(); },
    analyzeFiles: addFiles,
    dispose() {
      revokeUrls();
      fileInput.removeEventListener('change', onFileChange);
      dropzone.removeEventListener('dragover', onDragOver);
      dropzone.removeEventListener('dragleave', onDragLeave);
      dropzone.removeEventListener('drop', onDrop);
      panel.removeEventListener('click', onAddWingClick);
      titleInput.removeEventListener('input', onTitleInput);
      applyBtn.removeEventListener('click', onApply);
      resetBtn.removeEventListener('click', onReset);
      exportBtn.removeEventListener('click', onExport);
      apiSaveBtn.removeEventListener('click', onApiSave);
      apiClearBtn.removeEventListener('click', onApiClear);
      panel.removeEventListener('keydown', onKeyDown);
      panel.remove();
    }
  };
}
