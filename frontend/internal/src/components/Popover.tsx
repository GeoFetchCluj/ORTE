/**
 * D-83 small anchored popover (top-bar Case Studies, fleet time, map Layers). Closes on an outside
 * pointer-down or Escape; the trigger keeps `aria-expanded` in step.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

export function Popover({
  label,
  buttonClass,
  className = "",
  panelClass = "",
  align = "right",
  title,
  ariaLabel,
  role = "dialog",
  children,
}: {
  label: ReactNode;
  buttonClass: string;
  className?: string;
  panelClass?: string;
  align?: "left" | "right";
  title?: string;
  ariaLabel: string;
  role?: "dialog" | "menu";
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div className={`pop ${className}`} ref={ref}>
      <button
        type="button"
        className={buttonClass}
        aria-expanded={open}
        aria-haspopup={role === "menu" ? "menu" : "dialog"}
        title={title}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <div className={`pop-panel pop-${align} ${panelClass}`} role={role} aria-label={ariaLabel}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
