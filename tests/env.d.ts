/** Minimal ambient surface for the Node APIs used by Playwright/Vite configs (zero @types/node dependency). */
declare module 'node:os' {
  export function tmpdir(): string;
}
declare module 'node:path' {
  export function join(...paths: string[]): string;
}
declare const process: {
  env: Record<string, string | undefined>;
};
interface Buffer extends Uint8Array {}
declare const Buffer: {
  from(data: string, encoding: 'base64'): Buffer;
};
