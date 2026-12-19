/**
 * 共享材质 + 小型设备工厂。
 * 每个工厂返回 PropHandle：object 参与拾取/渲染，applyState 响应孪生状态，
 * tick 做逐帧动画（闪烁、门开合等）。
 */
import * as THREE from 'three';
import { tween } from '../core/tween';
import type { AssetState } from '../data/types';

// ---------- 共享材质 ----------
const std = (color: number, roughness = 0.85, metalness = 0.05) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

export const MAT = {
  slab: std(0xe3e2d7, 0.92),
  slabSide: std(0xcacfc2, 0.9),
  wall: std(0xf0eee2, 0.95),
  wallDark: std(0xdadccf, 0.95),
  glass: new THREE.MeshPhysicalMaterial({
    color: 0xa6bfb2,
    roughness: 0.12,
    metalness: 0.1,
    transparent: true,
    opacity: 0.15,
    side: THREE.DoubleSide
  }),
  glassShell: new THREE.MeshPhysicalMaterial({
    color: 0x9fc4e2,
    roughness: 0.06,
    metalness: 0.2,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide
  }),
  mullion: std(0x6e7e72, 0.6, 0.4),
  wood: std(0xa28a64, 0.8),
  woodLight: std(0xc0ad87, 0.8),
  fabric: std(0x8c9e84, 0.95),
  fabricDark: std(0x5b7868, 0.95),
  metal: std(0xb5bfb5, 0.45, 0.5),
  dark: std(0x40564b, 0.7, 0.3),
  white: std(0xf2f1e7, 0.9),
  red: std(0xc23b2e, 0.6),
  green: std(0x1f7a4d, 0.6),
  plant: std(0x759262, 0.95),
  floorTile: std(0xe7e3d6, 0.85),
  floorTileDark: std(0xa5afa0, 0.8),
  rack: std(0x46534c, 0.6, 0.35),
  ceiling: std(0xf4f2e7, 0.95)
};

// ---------- PropHandle ----------
export interface PropEnv {
  alarm: boolean;
  night: number;
}

export interface PropHandle {
  object: THREE.Object3D;
  applyState(s: AssetState): void;
  tick?(dt: number, t: number, env: PropEnv): void;
  /** 一次性演示动画（灭火器喷射、摄像头巡航等） */
  demo?(): void;
  /** 取消当前自有临时效果；可重复调用，不释放常驻或共享资源。 */
  cancelDemo?(): void;
}

// ---------- 几何工具 ----------
export class GeoMerger {
  private parts = new Map<string, THREE.BufferGeometry[]>();
  add(geo: THREE.BufferGeometry, mat4: THREE.Matrix4, key: string): void {
    // 圆角几何为非索引、普通盒体为索引；统一表示，避免整个材质批次静默消失。
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(mat4);
    if (!this.parts.has(key)) this.parts.set(key, []);
    this.parts.get(key)!.push(g);
  }
  /** key → material，返回合并后的网格列表 */
  build(matOf: (key: string) => THREE.Material): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    for (const [key, geos] of this.parts) {
      const merged = mergeGeometries(geos);
      if (merged) {
        const mesh = new THREE.Mesh(merged, matOf(key));
        mesh.name = key;
        meshes.push(mesh);
      }
    }
    return meshes;
  }
}

import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const m4 = (
  x: number,
  y: number,
  z: number,
  ry = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)),
    new THREE.Vector3(sx, sy, sz)
  );

export { m4 };

const boxGeoCache = new Map<string, THREE.BoxGeometry>();
const cylGeoCache = new Map<string, THREE.CylinderGeometry>();

export const boxGeo = (w: number, h: number, d: number): THREE.BoxGeometry => {
  const key = `${w}:${h}:${d}`;
  let geo = boxGeoCache.get(key);
  if (!geo) { geo = new THREE.BoxGeometry(w, h, d); boxGeoCache.set(key, geo); }
  return geo;
};
export const cylGeo = (rt: number, rb: number, h: number, seg = 14): THREE.CylinderGeometry => {
  const key = `${rt}:${rb}:${h}:${seg}`;
  let geo = cylGeoCache.get(key);
  if (!geo) { geo = new THREE.CylinderGeometry(rt, rb, h, seg); cylGeoCache.set(key, geo); }
  return geo;
};

// ---------- 设备工厂 ----------

/** 灭火器 */
export function makeFireExtinguisher(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const body = new THREE.Mesh(cylGeo(0.075, 0.075, 0.42), MAT.red.clone());
  body.position.y = 0.21;
  body.castShadow = true;
  const neck = new THREE.Mesh(cylGeo(0.025, 0.03, 0.07, 8), MAT.metal);
  neck.position.y = 0.45;
  const handle = new THREE.Mesh(boxGeo(0.12, 0.025, 0.05), MAT.dark);
  handle.position.set(0.02, 0.5, 0);
  const nozzle = new THREE.Mesh(cylGeo(0.012, 0.012, 0.14, 8), MAT.dark);
  nozzle.rotation.z = Math.PI / 2.4;
  nozzle.position.set(0.09, 0.44, 0);
  const base = new THREE.Mesh(cylGeo(0.085, 0.085, 0.03, 12), MAT.dark);
  base.position.y = 0.015;
  g.add(body, neck, handle, nozzle, base);
  const details = new GeoMerger();
  details.add(boxGeo(.076, .14, .007), m4(0, .25, .073), 'white');
  details.add(boxGeo(.045, .017, .008), m4(0, .29, .078), 'dark');
  const gauge = new THREE.Mesh(cylGeo(.024, .024, .018, 18), MAT.white);
  gauge.rotation.x = Math.PI / 2; gauge.position.set(.034, .448, .04);
  details.add(gauge.geometry, gauge.matrix.compose(gauge.position, gauge.quaternion, gauge.scale), 'white');
  details.add(boxGeo(.004, .019, .004), m4(.034, .452, .052), 'dark');
  const hose = new THREE.CatmullRomCurve3([new THREE.Vector3(-.018,.47,0),new THREE.Vector3(-.1,.45,.015),new THREE.Vector3(-.105,.26,.025),new THREE.Vector3(-.075,.19,.035)]);
  details.add(new THREE.TubeGeometry(hose, 10, .011, 5, false), new THREE.Matrix4(), 'dark');
  details.add(new THREE.TorusGeometry(.018, .004, 5, 12), m4(.065,.49,.025), 'metal');
  g.add(...details.build(key => key === 'white' ? MAT.white : key === 'metal' ? MAT.metal : MAT.dark));
  g.position.copy(pos);
  g.rotation.y = rotY;

  const mat = body.material as THREE.MeshStandardMaterial;
  let cancelCurrentDemo: (() => void) | undefined;
  return {
    object: g,
    applyState(s) {
      mat.emissive.setHex(0x000000);
      if (s.status === 'alarm') mat.emissive.setHex(0xff3020);
      else if (s.status === 'warning') mat.emissive.setHex(0xcc7700);
    },
    cancelDemo() { cancelCurrentDemo?.(); },
    demo() {
      cancelCurrentDemo?.();
      // 喷射演示：整体跳动 + 喷嘴白雾
      const spray = new THREE.Points(
        new THREE.BufferGeometry().setAttribute(
          'position',
          new THREE.Float32BufferAttribute(
            Array.from({ length: 60 }, () => (Math.random() - 0.5) * 0.3),
            3
          )
        ),
        new THREE.PointsMaterial({
          color: 0xeeeeee,
          size: 0.08,
          transparent: true,
          opacity: 0.9,
          depthWrite: false
        })
      );
      spray.position.set(0.16, 0.45, 0);
      g.add(spray);
      const dir = new THREE.Vector3(1, -0.35, 0);
      const vels: THREE.Vector3[] = [];
      const pa = spray.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pa.count; i++) {
        vels.push(
          dir
            .clone()
            .multiplyScalar(1.6 + Math.random())
            .add(
              new THREE.Vector3(
                (Math.random() - 0.5) * 0.6,
                Math.random() * 0.8,
                (Math.random() - 0.5) * 0.6
              )
            )
        );
      }
      const t0 = performance.now();
      let frame: number | null = null;
      let disposed = false;
      const cleanup = () => {
        if (disposed) return;
        disposed = true;
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        if (cancelCurrentDemo === cleanup) cancelCurrentDemo = undefined;
        g.remove(spray);
        // 仅喷射独占的资源；不能递归释放设备或共享 MAT/纹理。
        spray.geometry.dispose();
        spray.material.dispose();
      };
      cancelCurrentDemo = cleanup;
      const anim = () => {
        if (disposed) return; // 已取消但迟到的旧回调不可写已释放资源。
        frame = null;
        const dt = 0.016;
        for (let i = 0; i < pa.count; i++) {
          const v = vels[i];
          pa.setXYZ(
            i,
            pa.getX(i) + v.x * dt,
            pa.getY(i) + v.y * dt,
            pa.getZ(i) + v.z * dt
          );
          v.y -= 4.5 * dt;
        }
        pa.needsUpdate = true;
        if (performance.now() - t0 < 1600) frame = requestAnimationFrame(anim);
        else cleanup();
      };
      anim();
    }
  };
}

/** 烟感探测器 */
export function makeSmokeDetectorInst(): {
  geo: THREE.BufferGeometry;
  mat: THREE.MeshBasicMaterial;
} {
  const disc = cylGeo(0.09, 0.1, 0.035, 16);
  disc.translate(0, 0, 0);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  return { geo: disc, mat };
}

/** 消火栓（壁挂箱，门可开） */
export function makeHydrant(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const shell = new GeoMerger();
  for (const x of [-.34, .34]) shell.add(boxGeo(.02, .85, .2), m4(x, .85, 0), 'red');
  for (const y of [.435, 1.265]) shell.add(boxGeo(.7, .02, .2), m4(0, y, 0), 'red');
  shell.add(boxGeo(.66, .81, .018), m4(0, .85, -.091), 'red');
  const cabinet = shell.build(() => MAT.red)[0];
  cabinet.name = 'hydrant-cabinet-shell'; cabinet.castShadow = true;
  const inside = new THREE.Group();
  const hoses = new GeoMerger();
  for (const radius of [.14, .18, .22]) hoses.add(new THREE.TorusGeometry(radius, .018, 6, 28), m4(.01, .87, -.025), 'hose');
  const coil = hoses.build(() => MAT.white)[0]; coil.name = 'hydrant-hose';
  const valve = new THREE.Mesh(cylGeo(.04, .04, .16, 10), MAT.metal);
  valve.rotation.z = Math.PI / 2; valve.position.set(.15, .56, 0);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(.048, .008, 5, 16), MAT.red);
  wheel.position.set(.15, .61, .057);
  const nozzle = new THREE.Mesh(cylGeo(.016, .029, .34, 12), MAT.metal);
  nozzle.position.set(-.265, .78, -.015);
  inside.add(coil, valve, wheel, nozzle);
  const door = new THREE.Mesh(boxGeo(.66, .8, .02), MAT.white);
  door.position.set(.33, .85, 0);
  const hinge = new THREE.Group(); hinge.name = 'hydrant-door-hinge';
  hinge.position.set(-.33, 0, .1); hinge.add(door);
  const trim = new GeoMerger();
  trim.add(boxGeo(.025, .17, .024), m4(.59, .83, .043), 'metal');
  for (const y of [.755, .905]) trim.add(boxGeo(.025, .022, .05), m4(.59, y, .02), 'metal');
  for (const y of [.56, 1.14]) trim.add(boxGeo(.02, .07, .022), m4(.017, y, .016), 'metal');
  hinge.add(...trim.build(() => MAT.metal));
  const badge = new THREE.Mesh(boxGeo(.20, .07, .006), MAT.red);
  badge.position.set(.33, 1.12, .014); hinge.add(badge);
  g.add(cabinet, inside, hinge);
  g.position.copy(pos);
  g.rotation.y = rotY;

  let target = 0;
  return {
    object: g,
    applyState(s) {
      target = s.open ? 1 : 0;
    },
    tick() {
      const k = hinge.rotation.y + (target * -1.8 - hinge.rotation.y) * .12;
      hinge.rotation.y = k;
    }
  };
}

/** 手动报警按钮 */
export function makeAlarmPoint(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const box = new THREE.Mesh(boxGeo(0.12, 0.12, 0.045), MAT.red.clone());
  box.position.y = 1.35;
  const led = new THREE.Mesh(
    boxGeo(0.03, 0.03, 0.012),
    new THREE.MeshBasicMaterial({ color: 0x22cc44 })
  );
  led.position.set(0.03, 1.39, 0.026);
  const face = new THREE.Mesh(boxGeo(.072, .057, .006), MAT.white);
  face.position.set(-.008, 1.336, .027); g.add(face);
  g.add(box, led);
  g.position.copy(pos);
  g.rotation.y = rotY;
  const ledMat = led.material as THREE.MeshBasicMaterial;
  let alarm = false;
  return {
    object: g,
    applyState(s) {
      alarm = s.status === 'alarm';
      ledMat.color.setHex(alarm ? 0xff2211 : 0x22cc44);
    },
    tick(_dt, t) {
      if (alarm) ledMat.color.setHex(Math.sin(t * 12) > 0 ? 0xff2211 : 0x661111);
    }
  };
}

/** 疏散指示灯 */
export function makeExitSign(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const panel = new THREE.Mesh(
    boxGeo(0.34, 0.16, 0.05),
    new THREE.MeshBasicMaterial({ color: 0x1fae5e })
  );
  panel.position.y = 2.25;
  // 箭头（小人奔跑简化为箭头）
  const arrow = new THREE.Mesh(
    boxGeo(0.14, 0.03, 0.06),
    new THREE.MeshBasicMaterial({ color: 0xeafff2 })
  );
  arrow.position.set(-0.03, 2.25, 0.03);
  const head = new THREE.Mesh(
    new THREE.ConeGeometry(0.03, 0.06, 4),
    new THREE.MeshBasicMaterial({ color: 0xeafff2 })
  );
  head.rotation.z = -Math.PI / 2;
  head.position.set(0.06, 2.25, 0.03);
  const bar = new THREE.Mesh(boxGeo(0.38, 0.02, 0.08), MAT.dark);
  bar.position.y = 2.35;
  g.add(panel, arrow, head, bar);
  g.position.copy(pos);
  g.rotation.y = rotY;
  const mat = panel.material as THREE.MeshBasicMaterial;
  let alarm = false;
  return {
    object: g,
    applyState(s) {
      alarm = s.status === 'alarm';
    },
    tick(_dt, t, env) {
      if (alarm) {
        const f = Math.sin(t * 10) > 0;
        mat.color.setHex(f ? 0xff3222 : 0x881510);
      } else {
        mat.color.setHex(env.night > 0.4 ? 0x35ffa0 : 0x1fae5e);
      }
    }
  };
}

/** 房间门（含门框，面板绕铰链旋转） */
export function makeDoor(
  pos: THREE.Vector3,
  rotY = 0,
  width = 0.95,
  height = 2.1
): PropHandle {
  const g = new THREE.Group();
  const frameMat = MAT.wallDark;
  const t = 0.06;
  const jambL = new THREE.Mesh(boxGeo(t, height, 0.14), frameMat);
  jambL.position.set(-width / 2, height / 2, 0);
  const jambR = jambL.clone();
  jambR.position.x = width / 2;
  const head = new THREE.Mesh(boxGeo(width + t * 2, t, 0.14), frameMat);
  head.position.y = height;
  const hinge = new THREE.Group();
  hinge.position.set(-width / 2, 0, 0);
  const panel = new THREE.Mesh(boxGeo(width - 0.04, height - 0.05, 0.045), MAT.woodLight.clone());
  panel.position.set(width / 2, height / 2, 0);
  panel.castShadow = true;
  const metal = new GeoMerger();
  for (const side of [-1, 1]) {
    const stem = new THREE.CylinderGeometry(.018, .018, .035, 10).rotateX(Math.PI / 2);
    metal.add(stem, m4(width - .14, .98, side * .039), 'metal');
    metal.add(boxGeo(.11, .023, .025), m4(width - .18, .98, side * .058), 'metal');
    metal.add(boxGeo(.035, .13, .012), m4(width - .14, .98, side * .029), 'metal');
  }
  for (const y of [.25, height - .25]) metal.add(cylGeo(.011, .011, .07, 8), m4(.023,y,.024), 'metal');
  hinge.add(panel, ...metal.build(() => MAT.metal));
  g.add(jambL, jambR, head, hinge);
  g.position.copy(pos);
  g.rotation.y = rotY;

  let target = 0;
  return {
    object: g,
    applyState(s) {
      target = s.open ? 1 : 0;
    },
    tick() {
      hinge.rotation.y += (target * 1.75 - hinge.rotation.y) * 0.1;
    }
  };
}

/** 监控摄像头 */
export function makeCCTV(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const mount = new THREE.Mesh(cylGeo(0.02, 0.02, 0.16, 8), MAT.dark);
  mount.rotation.x = Math.PI / 2;
  mount.position.y = 2.72;
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 2.6;
  const body = new THREE.Mesh(boxGeo(0.09, 0.09, 0.2), MAT.white);
  const lens = new THREE.Mesh(cylGeo(0.032, 0.038, 0.05, 12), MAT.dark);
  lens.rotation.x = Math.PI / 2;
  lens.position.z = 0.12;
  const led = new THREE.Mesh(
    new THREE.SphereGeometry(0.012, 6, 6),
    new THREE.MeshBasicMaterial({ color: 0x33ff66 })
  );
  led.position.set(0.03, 0.05, 0.08);
  bodyPivot.add(body, lens, led);
  const hood = new GeoMerger();
  hood.add(boxGeo(.115,.013,.215),m4(0,.055,.014),'white');
  for (const x of [-.051,.051]) hood.add(boxGeo(.013,.055,.09),m4(x,.03,.076),'white');
  bodyPivot.add(...hood.build(() => MAT.white));
  const lensGlass = new THREE.Mesh(cylGeo(.024,.024,.008,16),MAT.glassShell);
  lensGlass.rotation.x=Math.PI/2;lensGlass.position.z=.149;bodyPivot.add(lensGlass);
  const plate = new THREE.Mesh(boxGeo(.1,.018,.12),MAT.metal);
  plate.position.set(0,2.72,-.045);g.add(plate);
  bodyPivot.rotation.x = 0.35;
  g.add(mount, bodyPivot);
  g.position.copy(pos);
  g.rotation.y = rotY;
  return {
    object: g,
    applyState() {},
    demo() {
      // 巡航：左右摆头一圈
      tween(3.2, (k) => {
        bodyPivot.rotation.y = Math.sin(k * Math.PI * 2) * 1.4;
      });
    }
  };
}

/** 环境传感器（温湿度 / CO2） */
export function makeSensor(pos: THREE.Vector3, rotY = 0): PropHandle {
  const g = new THREE.Group();
  const box = new THREE.Mesh(boxGeo(0.12, 0.18, 0.04), MAT.white);
  box.position.y = 1.45;
  const screen = new THREE.Mesh(
    boxGeo(0.08, 0.1, 0.012),
    new THREE.MeshBasicMaterial({ color: 0x66d9ff })
  );
  screen.position.set(0, 1.45, 0.024);
  g.add(box, screen);
  const vents = new GeoMerger();
  for (let i=0;i<4;i++) vents.add(boxGeo(.075,.004,.006),m4(0,1.382+i*.008,.023),'dark');
  vents.add(boxGeo(.026,.006,.006),m4(0,1.52,.025),'dark');
  g.add(...vents.build(() => MAT.dark));
  g.position.copy(pos);
  g.rotation.y = rotY;
  const sm = screen.material as THREE.MeshBasicMaterial;
  return {
    object: g,
    applyState(s) {
      sm.color.setHex(
        s.status === 'offline' ? 0x662222 : s.status === 'warning' ? 0xffa726 : 0x66d9ff
      );
    }
  };
}

/** 电梯厅门（两扇滑动门），由电梯系统驱动 */
export function makeShaftDoor(width = 1.1, height = 2.2): {
  group: THREE.Group;
  setOpening(k: number): void;
} {
  const g = new THREE.Group();
  const frame = new THREE.Group();
  for (const sign of [-1, 1]) {
    const jamb = new THREE.Mesh(boxGeo(0.12, height + 0.08, 0.16), MAT.metal);
    jamb.position.set(sign * (width / 2 + 0.06), (height + 0.08) / 2, -0.02);
    frame.add(jamb);
  }
  const head = new THREE.Mesh(boxGeo(width + 0.24, 0.12, 0.16), MAT.metal);
  head.position.set(0, height + 0.06, -0.02);
  frame.add(head);
  const doorMat = std(0xc7ccd4, 0.4, 0.7);
  const half = width / 2;
  const left = new THREE.Mesh(boxGeo(half, height, 0.05), doorMat);
  left.position.set(-half / 2, height / 2, 0.03);
  const right = new THREE.Mesh(boxGeo(half, height, 0.05), doorMat);
  right.position.set(half / 2, height / 2, 0.03);
  g.add(frame, left, right);
  return {
    group: g,
    setOpening(k: number) {
      left.position.x = -half / 2 - half * k;
      right.position.x = half / 2 + half * k;
    }
  };
}
