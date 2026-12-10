/** Authored 16 px stroke icons (1.6 stroke, round caps): one family for the whole console. */
const base = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
};

/** Inspector panel toggle: a window with its right panel filled when open. */
export function IconPanel({ open }: { open: boolean }) {
  return (
    <svg {...base}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="1.75" />
      <path d="M10 2.75v10.5" />
      {open && <path d="M11.6 5.2h0.9M11.6 7.4h0.9M11.6 9.6h0.9" />}
    </svg>
  );
}

export function IconClose() {
  return (
    <svg {...base}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function IconArrowRight() {
  return (
    <svg {...base} width={14} height={14}>
      <path d="M3 8h9M8.5 4.5L12 8l-3.5 3.5" />
    </svg>
  );
}

/** Map layers: three stacked sheets. */
export function IconLayers() {
  return (
    <svg {...base}>
      <path d="M8 2.5L14 5.5L8 8.5L2 5.5Z" />
      <path d="M2 8.25L8 11.25L14 8.25" />
      <path d="M2 11L8 14L14 11" />
    </svg>
  );
}

/** Search: magnifier. */
export function IconSearch() {
  return (
    <svg {...base}>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.2 10.2L13.5 13.5" />
    </svg>
  );
}
