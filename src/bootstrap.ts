import { loadRuntimeConfig } from './config/runtime';

void loadRuntimeConfig().then(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
  if (canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' })) {
    void import('./main').catch((error) => {
      if (document.querySelector<HTMLElement>('#webgl-error')!.hidden) throw error;
      return import('./ui/noWebGL').then((module) => module.mountNoWebGL());
    });
  } else {
    void import('./ui/noWebGL').then((module) => module.mountNoWebGL());
  }
});
