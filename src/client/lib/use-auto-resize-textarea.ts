import { useLayoutEffect, type RefObject } from 'react';

export function useAutoResizeTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  maxHeightPx = 168,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    const adjustHeight = () => {
      el.style.height = 'auto';
      const nextHeight = Math.min(Math.max(el.scrollHeight, 40), maxHeightPx);
      el.style.height = `${nextHeight}px`;
      el.style.overflowY = el.scrollHeight > maxHeightPx ? 'auto' : 'hidden';
    };

    adjustHeight();

    if (typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== lastWidth) {
        lastWidth = el.clientWidth;
        adjustHeight();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, value, maxHeightPx]);
}
