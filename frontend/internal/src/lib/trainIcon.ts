// Railway-operations train marker (D-76 3A, restyled): an upright front-view train glyph on a
// provenance-coloured disc, with a slim heading nose that alone rotates with `--tp-bearing`.
// Static markup only (no data interpolated), shared by the map pins and the legend swatch.

/** Upright front view: white body, windscreen and headlights cut out in the disc colour, two bogies. */
export const TRAIN_GLYPH_SVG =
  `<svg class="tp-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">` +
  `<path fill="#fff" d="M8 2.5h8a3 3 0 0 1 3 3V15a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 15V5.5a3 3 0 0 1 3-3Z"/>` +
  `<rect fill="currentColor" x="7.2" y="5.2" width="9.6" height="5.3" rx="1.3"/>` +
  `<circle fill="currentColor" cx="8.7" cy="14" r="1.15"/><circle fill="currentColor" cx="15.3" cy="14" r="1.15"/>` +
  `<path fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" d="M8.6 18.4 6.8 21.5M15.4 18.4l1.8 3.1"/>` +
  `</svg>`;

/**
 * Heading nose in a box 1.8× the disc (viewBox 36 = disc 20 + 8 each side), centred on the disc so
 * rotating it never moves the marker's anchor point. The base tucks under the disc's white ring and
 * the tip clears the selection ring.
 */
export const TRAIN_HEADING_SVG =
  `<svg class="tp-heading" viewBox="0 0 36 36" aria-hidden="true" focusable="false">` +
  `<path d="M18 0.6 22.2 9.6Q18 7.7 13.8 9.6Z"/>` +
  `</svg>`;

/** Inner markup of a map pin (the `<button>` itself is the MapLibre marker root and stays unstyled for position). */
export const TRAIN_PIN_HTML =
  `<span class="tp-body" aria-hidden="true"><span class="tp-ring"></span>${TRAIN_HEADING_SVG}` +
  `<span class="tp-disc">${TRAIN_GLYPH_SVG}</span></span>` +
  `<span class="tp-label"><b class="tp-num"></b><span class="tp-ttl num"></span></span>`;
