/**
 * 渲染引擎：场景、相机、控制器、光照与昼夜循环。
 * 1 单位 = 1 米。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { tickTweens, tween, killTask, type Task } from './tween';

export interface Engine {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  /** 一天中的小时数 0~24 */
  hour: number;
  /** 0=白天 1=深夜，用于窗口/路灯发光强度 */
  nightFactor: number;
  setTimeOfDay(h: number): void;
  flyTo(pos: THREE.Vector3, look: THREE.Vector3, dur?: number): void;
  cancelFly(): void;
  onTick(cb: (dt: number, t: number) => void): void;
}

const DAY_SKY = new THREE.Color(0x8ec4ec);
const DUSK_SKY = new THREE.Color(0xe98a5e);
const NIGHT_SKY = new THREE.Color(0x0a1024);

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function createEngine(canvas: HTMLCanvasElement): Engine {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x8ec4ec, 260, 950);

  const camera = new THREE.PerspectiveCamera(
    52,
    window.innerWidth / window.innerHeight,
    0.1,
    2000
  );
  camera.position.set(120, 95, 150);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 3;
  controls.maxDistance = 520;
  controls.target.set(0, 6, 0);

  // ---- 光照 ----
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 620;
  sun.shadow.camera.left = -170;
  sun.shadow.camera.right = 170;
  sun.shadow.camera.top = 170;
  sun.shadow.camera.bottom = -170;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  scene.add(sun.target);

  const hemi = new THREE.HemisphereLight(0xbfd8f2, 0x3c4550, 0.7);
  scene.add(hemi);
  const ambient = new THREE.AmbientLight(0x404860, 0.35);
  scene.add(ambient);

  const engine: Engine = {
    scene,
    camera,
    controls,
    renderer,
    hour: 10,
    nightFactor: 0,
    setTimeOfDay(h: number) {
      engine.hour = h;
      const elRatio = Math.sin(((h - 6) / 12) * Math.PI); // 6点/18点=0，正午=1
      const az = ((h - 6) / 12) * Math.PI;
      sun.position.set(
        Math.cos(az) * 130 - 20,
        Math.max(0.06, elRatio) * 150 + 8,
        Math.sin(az) * 55 + 40
      );
      sun.intensity = Math.max(0, elRatio) * 1.35 + 0.03;
      const dayMix = smooth(0.02, 0.38, elRatio);
      const sky = NIGHT_SKY.clone().lerp(DAY_SKY, dayMix);
      // 晨昏时刻混入橙色
      const dusk = Math.exp(-Math.pow(elRatio - 0.1, 2) / 0.006) * 0.55;
      sky.lerp(DUSK_SKY, dusk);
      sun.color.setHSL(0.09, 0.55 * dusk, 0.5 + 0.0); // 晨昏偏暖
      sun.color.lerp(new THREE.Color(0xffffff), 1 - dusk);
      hemi.intensity = 0.16 + 0.62 * dayMix;
      ambient.intensity = 0.22 + 0.16 * dayMix;
      engine.nightFactor = 1 - smooth(0.04, 0.32, elRatio);
      scene.background = sky;
      if (scene.fog) scene.fog.color.copy(sky).multiplyScalar(0.96);
    },
    flyTo(pos: THREE.Vector3, look: THREE.Vector3, dur = 1.6) {
      killTask(flyTask);
      const p0 = camera.position.clone();
      const t0 = controls.target.clone();
      const p1 = pos.clone();
      const t1 = look.clone();
      flyTask = tween(dur, (k) => {
        camera.position.lerpVectors(p0, p1, k);
        controls.target.lerpVectors(t0, t1, k);
      });
    },
    cancelFly() {
      killTask(flyTask);
      flyTask = null;
    },
    onTick(cb: (dt: number, t: number) => void) {
      tickCbs.push(cb);
    }
  };

  let flyTask: Task | null = null;
  const tickCbs: ((dt: number, t: number) => void)[] = [];

  // 用户手动拖动时取消自动飞行
  controls.addEventListener('start', () => engine.cancelFly());

  // ---- resize & 主循环 ----
  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);
  onResize();
  engine.setTimeOfDay(10);

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    tickTweens(dt);
    for (const cb of tickCbs) cb(dt, t);
    controls.update();
    renderer.render(scene, camera);
  });

  return engine;
}
