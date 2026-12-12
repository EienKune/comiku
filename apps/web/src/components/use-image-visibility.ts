import { useEffect, useRef, useState } from "react";

const listeners = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

// Pause signing and URL renewal outside the viewport, including cached pages.
export function useImageVisibility<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    const target = ref.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          listeners.get(entry.target)?.(entry.isIntersecting);
      },
      { rootMargin: "160px" },
    );
    listeners.set(target, setVisible);
    observer.observe(target);
    return () => {
      observer?.unobserve(target);
      listeners.delete(target);
      if (listeners.size === 0) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, []);
  return { ref, visible };
}
