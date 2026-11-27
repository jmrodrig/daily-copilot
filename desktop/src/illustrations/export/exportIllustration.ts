import { drawStrokes, type Comment, type Stroke } from "../../components/markupCore";

const ENG_VARS = [
  "--eng-bg",
  "--eng-stage",
  "--eng-grid",
  "--eng-grid-major",
  "--eng-primary",
  "--eng-primary-fill",
  "--eng-ref",
  "--eng-datum",
  "--eng-amber",
  "--eng-teal",
  "--eng-violet",
  "--eng-blue",
  "--eng-red",
  "--eng-text",
  "--eng-muted",
  "--eng-halo",
] as const;

const LIGHT_TOKEN_MAP: Record<(typeof ENG_VARS)[number], string> = {
  "--eng-bg": "#ffffff",
  "--eng-stage": "#ffffff",
  "--eng-grid": "rgba(16, 24, 32, 0.07)",
  "--eng-grid-major": "rgba(16, 24, 32, 0.15)",
  "--eng-primary": "#101820",
  "--eng-primary-fill": "rgba(16, 24, 32, 0.08)",
  "--eng-ref": "#6f7b84",
  "--eng-datum": "#1d6fd1",
  "--eng-amber": "#b07a1a",
  "--eng-teal": "#0f8c6d",
  "--eng-violet": "#6d4cd4",
  "--eng-blue": "#1d6fd1",
  "--eng-red": "#d13838",
  "--eng-text": "#101820",
  "--eng-muted": "#4b5762",
  "--eng-halo": "#ffffff",
};

const DARK_FALLBACK_MAP: Record<(typeof ENG_VARS)[number], string> = {
  "--eng-bg": "#131b21",
  "--eng-stage": "#0c1216",
  "--eng-grid": "rgba(108, 182, 234, 0.075)",
  "--eng-grid-major": "rgba(108, 182, 234, 0.17)",
  "--eng-primary": "#e8eef1",
  "--eng-primary-fill": "rgba(232, 238, 241, 0.09)",
  "--eng-ref": "#7c8c97",
  "--eng-datum": "#6cb6ea",
  "--eng-amber": "#f2b544",
  "--eng-teal": "#56c8a8",
  "--eng-violet": "#b7a3f2",
  "--eng-blue": "#6cb6ea",
  "--eng-red": "#ef6461",
  "--eng-text": "#e8eef1",
  "--eng-muted": "#97a5ae",
  "--eng-halo": "#0c1216",
};

function resolveThemeVars(svgEl: SVGSVGElement, theme: "current" | "light"): Record<string, string> {
  if (theme === "light") return { ...LIGHT_TOKEN_MAP };
  const computed = window.getComputedStyle(svgEl);
  const out: Record<string, string> = {};
  for (const key of ENG_VARS) {
    const val = computed.getPropertyValue(key).trim();
    out[key] = val || DARK_FALLBACK_MAP[key];
  }
  return out;
}

/**
 * Serialize a live `<IllustrationStage>` SVG into a self-contained standalone SVG document
 * with embedded CSS tokens and `.eng-label` halo rules so it renders identically outside the app.
 */
export function serializeStandaloneSvg(svgEl: SVGSVGElement, options: { theme: "current" | "light" } = { theme: "current" }): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const width = Number(svgEl.getAttribute("width")) || svgEl.clientWidth || 800;
  const height = Number(svgEl.getAttribute("height")) || svgEl.clientHeight || 480;

  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  if (!clone.getAttribute("viewBox")) {
    clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }

  // Strip interactive hover reticle from exported artwork
  const interactionLayer = clone.querySelector('[data-layer="interaction"]');
  if (interactionLayer) interactionLayer.remove();

  const vars = resolveThemeVars(svgEl, options.theme);
  const cssVars = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");

  const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");
  styleEl.textContent = `
:root, svg {
${cssVars}
}
.eng-label {
  font-family: "IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 500;
  fill: var(--eng-text);
  paint-order: stroke fill;
  stroke: var(--eng-halo);
  stroke-width: 3.5px;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.eng-label-muted { fill: var(--eng-muted); font-weight: 400; }
.eng-label-dim { fill: var(--eng-teal); font-weight: 600; }
.eng-label-datum { fill: var(--eng-datum); font-weight: 600; }
`;
  clone.insertBefore(styleEl, clone.firstChild);

  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

/** Rasterize an SVG element to a loaded `HTMLImageElement`. */
export function svgElementToImage(svgEl: SVGSVGElement, theme: "current" | "light" = "current"): Promise<HTMLImageElement> {
  const svgText = serializeStandaloneSvg(svgEl, { theme });
  const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not rasterize SVG illustration."));
    };
    img.src = url;
  });
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(title: string, fallback = "illustration"): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

export function downloadIllustrationSvg(svgEl: SVGSVGElement, title: string, theme: "current" | "light") {
  const svgText = serializeStandaloneSvg(svgEl, { theme });
  const suffix = theme === "light" ? "-print" : "";
  triggerDownload(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }), `${sanitizeFilename(title)}${suffix}.svg`);
}

export async function downloadIllustrationPng(
  svgEl: SVGSVGElement,
  title: string,
  scale: 2 | 3 = 2,
  theme: "current" | "light" = "current",
) {
  const width = Number(svgEl.getAttribute("width")) || svgEl.clientWidth || 800;
  const height = Number(svgEl.getAttribute("height")) || svgEl.clientHeight || 480;
  const img = await svgElementToImage(svgEl, theme);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, width, height);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed."))), "image/png");
  });
  triggerDownload(blob, `${sanitizeFilename(title)}-${scale}x.png`);
}

/**
 * Composite a rendered `<IllustrationStage>` SVG with hand-drawn markup strokes and numbered comment pins
 * into a crisp 2× PNG `File` ready to upload and send to Co-Pilot for visual revision.
 */
export async function compositeIllustrationWithMarkup(
  svgEl: SVGSVGElement,
  strokes: Stroke[],
  comments: Comment[],
  stageSize: { width: number; height: number },
  filename = "illustration-markup.png",
): Promise<File> {
  const scale = 2;
  const { width, height } = stageSize;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");

  ctx.scale(scale, scale);

  // 1. Base technical SVG
  const baseImg = await svgElementToImage(svgEl, "current");
  ctx.drawImage(baseImg, 0, 0, width, height);

  // 2. Redline / markup strokes in surface pixel coordinates
  drawStrokes(ctx, strokes);

  // 3. Numbered comment pins & readable callout badges so the vision model sees exact locations & text
  comments.forEach((c, idx) => {
    const num = String(idx + 1);
    ctx.save();
    // Pin circle
    ctx.beginPath();
    ctx.arc(c.x, c.y, 12, 0, Math.PI * 2);
    ctx.fillStyle = "#f2b544";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.font = '700 12px "IBM Plex Mono", monospace';
    ctx.fillStyle = "#101820";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(num, c.x, c.y + 0.5);

    // Compact label chip next to pin if comment has text
    const trimmed = c.text.trim();
    if (trimmed) {
      const snippet = trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed;
      ctx.font = '600 12px "IBM Plex Sans", sans-serif';
      const tw = ctx.measureText(snippet).width;
      const boxW = tw + 14;
      const boxH = 24;
      const bx = Math.min(Math.max(8, c.x + 16), Math.max(8, width - boxW - 8));
      const by = Math.min(Math.max(8, c.y - boxH / 2), Math.max(8, height - boxH - 8));

      ctx.fillStyle = "rgba(16, 24, 32, 0.92)";
      ctx.strokeStyle = "#f2b544";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f3f5f6";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(snippet, bx + 7, by + boxH / 2 + 0.5);
    }
    ctx.restore();
  });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode markup PNG."))), "image/png");
  });
  return new File([blob], filename, { type: "image/png" });
}
