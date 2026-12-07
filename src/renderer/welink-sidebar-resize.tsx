import React, { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

const defaultWidth = 284;
const minWidth = 200;
const maxWidth = 480;
const minDetailWidth = 380;
const separatorWidth = 9;
const keyboardStep = 24;

export function useWeLinkSidebarResize(active: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; width: number }>(undefined);
  const [preferredWidth, setPreferredWidth] = useState(defaultWidth);
  const [limit, setLimit] = useState(maxWidth);
  const [dragging, setDragging] = useState(false);
  const minimum = Math.min(minWidth, limit);
  const clamp = (value: number) => Math.round(Math.max(minimum, Math.min(value, limit)));
  const width = clamp(preferredWidth);

  useLayoutEffect(() => {
    const element = body.current;
    if (!active || !element) return;
    const measure = () => {
      const available = Math.floor(element.getBoundingClientRect().width);
      if (available) setLimit(Math.min(maxWidth, Math.max(0, available - minDetailWidth - separatorWidth)));
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);

  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, width };
    setDragging(true);
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (start?.pointerId === event.pointerId) setPreferredWidth(clamp(start.width + event.clientX - start.x));
  };
  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = undefined;
    setDragging(false);
  };
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? limit : width + (event.key === 'ArrowLeft' ? -keyboardStep : keyboardStep);
    setPreferredWidth(clamp(next));
  };

  return { body, dragging, style: { '--welink-sidebar-width': `${width}px` } as CSSProperties, width, minimum, limit, begin, move, end, keyDown,
    reset: () => setPreferredWidth(defaultWidth) };
}

export function WeLinkSidebarSplitter({ resize, controls }: { resize: ReturnType<typeof useWeLinkSidebarResize>; controls: string }) {
  return <button type="button" className="welink-sidebar-resize" role="separator" aria-label="调整 WeLink 对话列表宽度" aria-controls={controls}
    aria-orientation="vertical" aria-valuemin={resize.minimum} aria-valuemax={resize.limit} aria-valuenow={resize.width} aria-valuetext={`${resize.width} 像素`}
    title="左右拖动调整宽度，双击恢复默认" onPointerDown={resize.begin} onPointerMove={resize.move} onPointerUp={resize.end}
    onPointerCancel={resize.end} onLostPointerCapture={resize.end} onKeyDown={resize.keyDown} onDoubleClick={resize.reset}/>;
}
