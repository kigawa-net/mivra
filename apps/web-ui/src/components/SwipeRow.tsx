import { useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

/**
 * Touch-only swipe wrapper for a message row. Swiping right stars the message,
 * swiping left moves it to the trash. Vertical scrolling is left to the browser.
 */
export function SwipeRow({ onSwipeLeft, onSwipeRight, children }: {
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  children: ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const offsetRef = useRef(0);
  const draggingRef = useRef(false);
  const suppressClickRef = useRef(false);

  function onTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY };
    offsetRef.current = 0;
    draggingRef.current = false;
    suppressClickRef.current = false;
  }

  function onTouchMove(event: React.TouchEvent<HTMLDivElement>) {
    const start = startRef.current;
    if (!start || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (!draggingRef.current) {
      if (Math.abs(deltaX) < 12 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.4) return;
      draggingRef.current = true;
      suppressClickRef.current = true;
      setDragging(true);
    }
    const clamped = Math.max(-96, Math.min(96, deltaX));
    offsetRef.current = clamped;
    setOffset(clamped);
  }

  function onTouchEnd() {
    if (draggingRef.current) {
      if (offsetRef.current <= -72) onSwipeLeft?.();
      else if (offsetRef.current >= 72) onSwipeRight?.();
    }
    setOffset(0);
    setDragging(false);
    offsetRef.current = 0;
    startRef.current = null;
    draggingRef.current = false;
    window.setTimeout(() => { suppressClickRef.current = false; }, 0);
  }

  return <div
    className={dragging ? 'swipe-row dragging' : 'swipe-row'}
    onTouchStart={onTouchStart}
    onTouchMove={onTouchMove}
    onTouchEnd={onTouchEnd}
    onTouchCancel={onTouchEnd}
    onClickCapture={(event) => {
      if (!suppressClickRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      suppressClickRef.current = false;
    }}
  >
    <span className="swipe-hint swipe-hint-right" aria-hidden="true"><Icon name="star" size={16} />スター</span>
    <span className="swipe-hint swipe-hint-left" aria-hidden="true"><Icon name="trash" size={16} />ゴミ箱</span>
    <div className="swipe-content" style={offset ? { transform: `translateX(${offset}px)` } : undefined}>
      {children}
    </div>
  </div>;
}
