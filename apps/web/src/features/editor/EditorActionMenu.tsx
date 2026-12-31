import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../../components/ui";

export function EditorFileActions({ children }: { children: ReactNode }) {
  const [compact, setCompact] = useState(
    () => window.matchMedia?.("(max-width: 1100px)").matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 1100px)");
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return compact ? (
    <EditorActionMenu label="工具">{children}</EditorActionMenu>
  ) : (
    <>{children}</>
  );
}

export function EditorActionMenu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusActionOnOpen = useRef(false);
  const panelId = useId();
  const focusTrigger = () =>
    root.current?.querySelector<HTMLButtonElement>("button")?.focus();

  useLayoutEffect(() => {
    if (!open) return;
    function position() {
      const element = panel.current;
      if (!element) return;
      element.style.transform = "none";
      const bounds = element.getBoundingClientRect();
      const shift = Math.max(
        8 - bounds.left,
        Math.min(0, window.innerWidth - 8 - bounds.right),
      );
      element.style.transform = `translateX(${shift}px)`;
    }
    position();
    if (focusActionOnOpen.current) {
      panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
      focusActionOnOpen.current = false;
    }
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div
      className="editor-submission-more"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          focusTrigger();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          focusActionOnOpen.current = true;
          setOpen(true);
          if (open)
            panel.current
              ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
              ?.focus();
        }
      }}
    >
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        {label} <ChevronDown size={14} aria-hidden="true" />
      </Button>
      {open && (
        <div
          id={panelId}
          className="editor-submission-more__panel"
          ref={panel}
          onClickCapture={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button:enabled")
            )
              focusTrigger();
          }}
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button:enabled")
            )
              setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
