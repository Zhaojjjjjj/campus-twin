/** 米制建筑沙盘渲染器：环境反射、柔光、可中断相机与独立视口。 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { tickTweens, tween, killTask, easeOut, hasActiveTweens, type Task } from './tween';

export interface Engine {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  renderer: THREE.WebGLRenderer;
  hour: number;
  nightFactor: number;
  readonly isIdle: boolean;
  readonly renderCount: number;
  readonly contextLost: boolean;
  setTimeOfDay(h: number): void;
  setInteriorLighting(on: boolean): void;
  flyTo(pos: THREE.Vector3, look: THREE.Vector3, dur?: number): void;
  cancelFly(): void;
  /** Wake the demand-driven render loop for at least one settle window. */
  requestRender(): void;
  /** Declare whether a subsystem (e.g. alarm, elevator motion, demo) requires continuous frame ticks. */
  setContinuous(key: string, active: boolean): void;
  onTick(cb: (dt: number, t: number) => void): () => void;
  onContextLost(cb: () => void): () => void;
  onContextRestored(cb: () => void): () => void;
  dispose(): void;
}

const DAY = new THREE.Color(0xeeeee5);
const NIGHT = new THREE.Color(0x273a3c);
const IDLE_GRACE_SECONDS = 0.45;
const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);

export function createEngine(canvas: HTMLCanvasElement): Engine {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = DAY.clone();
  scene.fog = new THREE.Fog(DAY, 1400, 2400);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.025).texture;
  scene.environmentIntensity = 0.45;
  room.dispose();
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(38, 1, 0.15, 1800);
  camera.position.set(180, 158, 205);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.maxPolarAngle = Math.PI * 0.43;
  controls.minDistance = 5;
  controls.maxDistance = 1600;
  controls.target.set(0, 4, 0);
  controls.screenSpacePanning = true;

  const sun = new THREE.DirectionalLight(0xfff2da, 2.6);
  sun.position.set(-90, 150, 75);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 500;
  sun.shadow.camera.left = -160;
  sun.shadow.camera.right = 160;
  sun.shadow.camera.top = 130;
  sun.shadow.camera.bottom = -130;
  sun.shadow.bias = -0.00015;
  sun.shadow.normalBias = 0.018;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xf6f3df, 0xa9b69a, 1.65);
  const fill = new THREE.DirectionalLight(0xe3efed, 0.65);
  fill.position.set(100, 80, -90);
  scene.add(hemi, fill);

  const groundMat = new THREE.MeshStandardMaterial({ color: 0xeeeee5, roughness: 1, metalness: 0 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600), groundMat);
  ground.name = 'studio-ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -1.7;
  ground.receiveShadow = true;
  scene.add(ground);

  // 总览与近景共享一张阴影图，随观察目标收紧覆盖，避免室内仍摊用320米阴影。
  const sunOffset = sun.position.clone();
  const shadowCenter = new THREE.Vector3();
  let shadowSpan = 0;
  function focusShadows() {
    const distance = camera.position.distanceTo(controls.target);
    // 远景不能仍用15厘米近裁剪面，否则厘米级路面/窗框共享深度值并出现三角闪斑。
    const near = THREE.MathUtils.clamp(distance / 90, 0.12, 8);
    if (Math.abs(camera.near - near) > 0.005) { camera.near = near; camera.updateProjectionMatrix(); }
    const span = THREE.MathUtils.clamp(distance * 0.63, 24, 160);
    if (Math.abs(span - shadowSpan) > 0.3) {
      shadowSpan = span;
      Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span });
      sun.shadow.camera.updateProjectionMatrix();
    }
    const texel = shadowSpan * 2 / sun.shadow.mapSize.x;
    shadowCenter.set(Math.round(controls.target.x / texel) * texel, Math.max(0, controls.target.y), Math.round(controls.target.z / texel) * texel);
    sun.target.position.copy(shadowCenter); sun.position.copy(sunOffset).add(shadowCenter);
  }

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let flyTask: Task | null = null;
  const ticks = new Set<(dt: number, t: number) => void>();
  const continuous = new Set<string>();
  const contextLostSubs = new Set<() => void>();
  const contextRestoredSubs = new Set<() => void>();
  let indoor = false;
  let disposed = false;
  let paused = document.hidden;
  let contextLost = false;
  let loopActive = false;
  let isIdle = false;
  let dirty = true;
  let idleElapsed = 0;
  let renderCount = 0;

  const clock = new THREE.Clock();
  const stopLoop = () => {
    if (!loopActive) return;
    loopActive = false;
    renderer.setAnimationLoop(null);
  };
  const renderFrame = () => {
    if (disposed || contextLost) return;
    const dt = Math.min(clock.getDelta(), 0.1);
    const time = clock.elapsedTime;
    const wasDirty = dirty;
    dirty = false;
    tickTweens(dt);
    // 本帧快照：新增订阅下帧生效，已退订项即使在快照中也不再运行。
    for (const cb of [...ticks]) if (ticks.has(cb)) cb(dt, time);
    controls.update();
    focusShadows();
    renderer.render(scene, camera);
    renderCount++;
    if (wasDirty || dirty || hasActiveTweens() || continuous.size > 0 || controls.autoRotate) {
      idleElapsed = 0;
      isIdle = false;
    } else {
      idleElapsed += dt;
      if (idleElapsed >= IDLE_GRACE_SECONDS) {
        isIdle = true;
        stopLoop();
      }
    }
  };
  const startLoop = () => {
    if (disposed || paused || contextLost) return;
    isIdle = false;
    if (loopActive) return;
    loopActive = true;
    clock.getDelta();
    renderer.setAnimationLoop(renderFrame);
  };
  const requestRender = () => {
    if (disposed) return;
    dirty = true;
    idleElapsed = 0;
    if (!paused && !contextLost) startLoop();
  };

  const engine: Engine = {
    scene, camera, controls, renderer, hour: 10, nightFactor: 0,
    get isIdle() { return isIdle; },
    get renderCount() { return renderCount; },
    get contextLost() { return contextLost; },
    setTimeOfDay(h) {
      const hour = ((h % 24) + 24) % 24;
      engine.hour = hour;
      const elevation = Math.sin((hour - 6) / 12 * Math.PI);
      const daylight = smooth(-0.12, 0.35, elevation);
      const night = 1 - smooth(0, 0.32, elevation);
      engine.nightFactor = night;
      const azimuth = (hour - 6) / 12 * Math.PI;
      sunOffset.set(-Math.cos(azimuth) * 130 - 25, Math.max(0.28, elevation) * 160, 85);
      sun.intensity = indoor ? 0.08 + 1.55 * daylight : 0.25 + 1.95 * daylight;
      sun.color.setHex(daylight > 0.9 ? 0xfff2da : daylight > 0.25 ? 0xf5c795 : 0xcadfe7);
      hemi.intensity = indoor ? 0.20 + 0.42 * daylight : 0.58 + 0.35 * daylight;
      fill.intensity = indoor ? 0.12 + 0.16 * daylight : 0.32 + 0.12 * daylight;
      scene.environmentIntensity = indoor ? 0.14 + 0.18 * daylight : 0.20 + 0.20 * daylight;
      const backdrop = NIGHT.clone().lerp(DAY, daylight);
      scene.background = backdrop;
      if (scene.fog) scene.fog.color.copy(backdrop);
      groundMat.color.copy(backdrop);
      document.documentElement.dataset.sceneTime = night > 0.5 ? 'night' : 'day';
      requestRender();
    },
    setInteriorLighting(on) {
      if (indoor === on) return;
      indoor = on;
      engine.setTimeOfDay(engine.hour);
    },
    flyTo(pos, look, duration = 1.2) {
      killTask(flyTask);
      controls.autoRotate = false;
      if (motionQuery.matches || duration === 0) {
        camera.position.copy(pos);
        controls.target.copy(look);
        controls.update();
        flyTask = null;
        requestRender();
        return;
      }
      const from = camera.position.clone();
      const target = controls.target.clone();
      const to = pos.clone();
      const nextTarget = look.clone();
      flyTask = tween(duration, k => {
        camera.position.lerpVectors(from, to, k);
        controls.target.lerpVectors(target, nextTarget, k);
      }, { ease: easeOut, done: () => { flyTask = null; requestRender(); } });
      requestRender();
    },
    cancelFly() { killTask(flyTask); flyTask = null; },
    requestRender,
    setContinuous(key, active) {
      if (active) {
        const added = !continuous.has(key);
        continuous.add(key);
        if (added) requestRender();
      } else {
        continuous.delete(key);
      }
    },
    onTick(cb) {
      // 每次注册使用独立包装，同一个回调也能分别退订。
      const tick = (dt: number, t: number) => cb(dt, t);
      ticks.add(tick);
      requestRender();
      return () => { ticks.delete(tick); };
    },
    onContextLost(cb) { contextLostSubs.add(cb); return () => { contextLostSubs.delete(cb); }; },
    onContextRestored(cb) { contextRestoredSubs.add(cb); return () => { contextRestoredSubs.delete(cb); }; },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();
      engine.cancelFly();
      ticks.clear();
      continuous.clear();
      contextLostSubs.clear();
      contextRestoredSubs.clear();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('webglcontextlost', onWebGLContextLost);
      canvas.removeEventListener('webglcontextrestored', onWebGLContextRestored);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      observer.disconnect();
      controls.dispose();
      ground.geometry.dispose();
      groundMat.dispose();
      if (scene.environment) {
        scene.environment.dispose();
        scene.environment = null;
      }
      sun.shadow.map?.dispose();
      renderer.dispose();
    }
  };
  const onControlStart = () => { engine.cancelFly(); requestRender(); };
  const onControlChange = () => requestRender();
  controls.addEventListener('start', onControlStart);
  controls.addEventListener('change', onControlChange);

  const onWebGLContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    stopLoop();
    contextLostSubs.forEach(cb => cb());
  };
  const onWebGLContextRestored = () => {
    contextLost = false;
    requestRender();
    contextRestoredSubs.forEach(cb => cb());
  };
  canvas.addEventListener('webglcontextlost', onWebGLContextLost);
  canvas.addEventListener('webglcontextrestored', onWebGLContextRestored);

  // CSS 决定真实画布区域，侧栏和移动布局不再影响相机比例。
  const resize = () => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    requestRender();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas.parentElement ?? canvas);
  window.addEventListener('resize', resize);
  resize();
  engine.setTimeOfDay(10);

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.hidden) {
      paused = true;
      stopLoop();
    } else if (paused) {
      paused = false;
      requestRender();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (!paused) startLoop();
  return engine;
}
