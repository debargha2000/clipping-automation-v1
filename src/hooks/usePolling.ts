import { useEffect } from 'react';

export function usePolling(onTick: () => void | Promise<void>, enabled: boolean, intervalMs: number) {
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      void onTick();
    }, intervalMs);
    return () => clearInterval(id);
  }, [onTick, enabled, intervalMs]);
}
