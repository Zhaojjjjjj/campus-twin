/** 极简补间动画：驱动相机飞行、楼层爆炸、门窗开合等 */

export type EaseFn = (k: number) => number;

export const easeInOut: EaseFn = (k) =>
  k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
export const easeOut: EaseFn = (k) => 1 - Math.pow(1 - k, 3);
export const linear: EaseFn = (k) => k;

export interface Task {
  t: number;
  dur: number;
  delay: number;
  ease: EaseFn;
  update: (k: number) => void;
  done?: () => void;
  dead: boolean;
}

const tasks: Task[] = [];

export function tween(
  dur: number,
  update: (k: number) => void,
  opts: { ease?: EaseFn; delay?: number; done?: () => void } = {}
): Task {
  const task: Task = {
    t: 0,
    dur: Math.max(0.0001, dur),
    delay: opts.delay ?? 0,
    ease: opts.ease ?? easeInOut,
    update,
    done: opts.done,
    dead: false
  };
  tasks.push(task);
  return task;
}

export function killTask(task: Task | null | undefined): void {
  if (task) task.dead = true;
}

export function tickTweens(dt: number): void {
  for (let i = tasks.length - 1; i >= 0; i--) {
    const tk = tasks[i];
    if (tk.dead) {
      tasks.splice(i, 1);
      continue;
    }
    if (tk.delay > 0) {
      tk.delay -= dt;
      continue;
    }
    tk.t += dt;
    const k = Math.min(1, tk.t / tk.dur);
    tk.update(tk.ease(k));
    if (k >= 1) {
      tk.dead = true;
      tasks.splice(i, 1);
      tk.done?.();
    }
  }
}

export function hasActiveTweens(): boolean {
  for (let i = 0; i < tasks.length; i++) {
    if (!tasks[i].dead) return true;
  }
  return false;
}

/** 数值插值工具：在 update 回调里用 from + (to-from)*k */
export function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}
