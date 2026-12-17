import { useRef, type TouchEventHandler } from 'react';

export function useSwipeGesture({ onSwipeRight, onSwipeLeft, minDx = 70, maxDy = 45 }: {
  onSwipeRight?: () => void;
  onSwipeLeft?: () => void;
  minDx?: number;
  maxDy?: number;
}): { onTouchStart: TouchEventHandler; onTouchEnd: TouchEventHandler } {
  const startRef = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: e => {
      const t = e.touches?.[0];
      if (t) startRef.current = { x: t.clientX, y: t.clientY };
    },
    onTouchEnd: e => {
      const start = startRef.current;
      startRef.current = null;
      const t = e.changedTouches?.[0];
      if (!start || !t) return;
      const dx = t.clientX - start.x;
      const dy = Math.abs(t.clientY - start.y);
      if (dy > maxDy) return;
      if (dx >= minDx) onSwipeRight?.();
      else if (dx <= -minDx) onSwipeLeft?.();
    },
  };
}
