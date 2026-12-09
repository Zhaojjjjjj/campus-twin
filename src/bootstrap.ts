import { loadPublishedBuildings } from './config/published';
import { loadRuntimeConfig } from './config/runtime';

void Promise.all([loadRuntimeConfig(), loadPublishedBuildings()])
  .then(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
    if (canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' })) {
      void import('./main').catch((error) => {
        if (document.querySelector<HTMLElement>('#webgl-error')!.hidden) throw error;
        return import('./ui/noWebGL').then((module) => module.mountNoWebGL());
      });
    } else {
      void import('./ui/noWebGL').then((module) => module.mountNoWebGL());
    }
  })
  .catch(() => {
    document.getElementById('boot-status')?.remove();
    const status = document.querySelector<HTMLElement>('#webgl-error')!;
    status.hidden = false;
    status.textContent = '无法加载园区空间版本，请刷新页面重试。';
  });
