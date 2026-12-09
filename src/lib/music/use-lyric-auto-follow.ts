import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
  type WheelEvent,
  type TouchEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

/** Manual reading must win over the playback clock. Reset only for a new lyric
 * session or an explicit request to follow the playing line again. */
export function useLyricAutoFollow<T extends HTMLElement>(
  scroller: RefObject<T | null>,
  key: string,
  enabled: boolean,
) {
  const held = useRef(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    held.current = false;
    setPaused(false);
  }, [key, enabled]);

  const pause = useCallback(() => {
    const view = scroller.current;
    if (!enabled || held.current || !view || view.scrollHeight <= view.clientHeight) return;
    held.current = true;
    setPaused(true);
    // Stop an in-progress smooth auto-scroll before the browser applies the user's input.
    view.scrollTo({ top: view.scrollTop, behavior: "instant" });
  }, [enabled, scroller]);

  const resume = useCallback(() => {
    held.current = false;
    setPaused(false);
  }, []);
  const canFollow = useCallback(() => !held.current, []);
  return {
    paused: enabled && paused,
    resume,
    canFollow,
    handlers: {
      onWheel: (event: WheelEvent<T>) => {
        if (!event.ctrlKey && event.deltaY !== 0) pause();
      },
      onTouchMove: (_event: TouchEvent<T>) => pause(),
      onPointerDown: (event: PointerEvent<T>) => {
        // Native scrollbar dragging or middle-button autoscroll.
        if (
          event.button === 1 ||
          (event.button === 0 &&
            event.target === event.currentTarget &&
            event.pointerType === "mouse")
        )
          pause();
      },
      onKeyDown: (event: KeyboardEvent<T>) => {
        if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
        if (
          ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key) ||
          (event.key === " " && event.target === event.currentTarget)
        )
          pause();
      },
    },
  };
}
