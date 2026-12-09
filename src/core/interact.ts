/**
 * 场景拾取：悬停高亮 + 单击选择 + 双击进入。
 * 可拾取对象需挂 userData.pick = { kind, id, resolve? }；
 * InstancedMesh 用 resolve(instanceId) 返回资产 id。
 */
import * as THREE from 'three';
import type { IfcComponent } from '../../shared/space-model.mjs';
import type { Engine } from './engine';

export interface PickData {
  kind: 'asset' | 'building';
  id: string;
  component?: IfcComponent;
  resolve?: (instanceId: number) => string;
}

export type Pick = { data: PickData; point: THREE.Vector3 } | null;

export interface PickHandlers {
  onHover(p: Pick, x: number, y: number): void;
  onSelect(p: Pick): void;
  onDoubleClick(p: Pick): void;
}

export function initPicking(
  engine: Engine,
  getRoots: () => THREE.Object3D[],
  h: PickHandlers
): () => void {
  const canvas = engine.renderer.domElement;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let pendingMove: { x: number; y: number } | null = null;
  let downXY: { x: number; y: number } | null = null;

  const toNDC = (x: number, y: number) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  };

  /** 命中的对象或其祖先链是否可见（Raycaster 不检查 visible，需自行过滤） */
  const chainVisible = (o: THREE.Object3D | null): boolean => {
    let cur: THREE.Object3D | null = o;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  };

  const castAt = (x: number, y: number): Pick => {
    toNDC(x, y);
    raycaster.setFromCamera(ndc, engine.camera);
    const hits = raycaster.intersectObjects(getRoots(), true);
    for (const hit of hits) {
      if (!chainVisible(hit.object)) continue;
      const component = hit.faceIndex != null && hit.object.userData.ifcPick?.(hit.faceIndex);
      if (component) return { data: component, point: hit.point.clone() };
      // 沿父链寻找 pick 标记
      let o: THREE.Object3D | null = hit.object;
      while (o) {
        const p = o.userData.pick as PickData | undefined;
        if (p) {
          const id = p.resolve && hit.instanceId !== undefined ? p.resolve(hit.instanceId) : p.id;
          if (!id) break; // 实例未映射到资产（如装饰件）
          return { data: { ...p, id }, point: hit.point.clone() };
        }
        o = o.parent;
      }
    }
    return null;
  };

  const onPointerMove = (e: PointerEvent) => {
    pendingMove = { x: e.clientX, y: e.clientY };
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    downXY = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    if (!downXY) return;
    const dx = e.clientX - downXY.x;
    const dy = e.clientY - downXY.y;
    downXY = null;
    if (dx * dx + dy * dy > 25) return; // 拖拽，不算点击
    h.onSelect(castAt(e.clientX, e.clientY));
  };
  const onDoubleClick = (e: MouseEvent) => {
    h.onDoubleClick(castAt(e.clientX, e.clientY));
  };
  const onPointerCancel = () => { downXY = null; };
  const onPointerLeave = () => {
    pendingMove = null;
    h.onHover(null, 0, 0);
  };
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);

  const unsubscribeTick = engine.onTick(() => {
    if (!pendingMove) return;
    const pm = pendingMove;
    pendingMove = null;
    h.onHover(castAt(pm.x, pm.y), pm.x, pm.y);
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    pendingMove = null;
    downXY = null;
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('dblclick', onDoubleClick);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    canvas.removeEventListener('pointerleave', onPointerLeave);
    unsubscribeTick();
  };
}
