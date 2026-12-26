import { vi } from "vitest";

export async function soon(timeout = 1): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(), timeout);
    vi.advanceTimersByTime(timeout);
  });
}
