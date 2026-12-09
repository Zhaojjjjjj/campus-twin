import { defineConfig } from 'vite';

import { scheduleBackups } from './server/scheduled-backup.mjs';
import { orderService } from './server/orders.mjs';

export default defineConfig({
  plugins: [{
    name: 'campus-work-orders',
    configureServer(server) {
      server.middlewares.use(orderService(undefined, server.httpServer));
      scheduleBackups(server.httpServer);
    },
    configurePreviewServer(server) {
      server.middlewares.use(orderService(undefined, server.httpServer));
      scheduleBackups(server.httpServer);
    }
  }],
  base: './',
  server: { host: true, port: 5173 },
  build: { rollupOptions: {input: {campus:'index.html', space:'space-admin.html'}}, target: 'es2022', chunkSizeWarningLimit: 1200 }
});
