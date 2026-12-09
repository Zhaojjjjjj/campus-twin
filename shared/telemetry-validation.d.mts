import type { AssetState } from '../src/data/types';
export function isRecord(value: unknown): value is Record<string, unknown>;
export function validText(value: unknown, max: number): value is string;
export function finite(value: unknown, min: number, max: number): value is number;
export function validateStatePatch(
  input: unknown,
  client?: boolean
): { ok: true; value: Partial<AssetState> } | { ok: false; reason: string };
