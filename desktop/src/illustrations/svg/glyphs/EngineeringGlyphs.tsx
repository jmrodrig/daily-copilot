import type { MarkerGlyph } from "../../schema/scene";

export interface EngineeringGlyphProps {
  glyph: MarkerGlyph;
  /** Counter-clockwise world rotation in degrees (negated for SVG screen space). */
  angle?: number;
  highlighted?: boolean;
}

/**
 * Constant-screen-pixel engineering symbols centered at (0, 0).
 * Wrap in `<g transform="translate(x, y) scale(1/zoomK)">` so symbols never bloat or shrink when zooming.
 */
export function EngineeringGlyph({ glyph, angle = 0, highlighted = false }: EngineeringGlyphProps) {
  const rot = angle ? `rotate(${-angle})` : undefined;

  return (
    <g transform={rot} className="eng-glyph">
      {highlighted && <circle cx={0} cy={0} r={14} fill="var(--eng-amber)" fillOpacity={0.18} stroke="var(--eng-amber)" strokeWidth={1.2} />}
      {renderGlyphBody(glyph)}
    </g>
  );
}

function renderGlyphBody(glyph: MarkerGlyph) {
  switch (glyph) {
    case "cg":
      // Naval/engineering Center of Gravity: quartered black/white (primary/stage) circle with crosshair
      return (
        <g>
          <circle cx={0} cy={0} r={7.5} fill="var(--eng-stage)" stroke="var(--eng-red)" strokeWidth={1.6} />
          <path d="M 0 0 L 7.5 0 A 7.5 7.5 0 0 0 0 -7.5 Z" fill="var(--eng-red)" />
          <path d="M 0 0 L -7.5 0 A 7.5 7.5 0 0 0 0 7.5 Z" fill="var(--eng-red)" />
          <line x1={-11} y1={0} x2={11} y2={0} stroke="var(--eng-red)" strokeWidth={1} strokeOpacity={0.75} />
          <line x1={0} y1={-11} x2={0} y2={11} stroke="var(--eng-red)" strokeWidth={1} strokeOpacity={0.75} />
        </g>
      );

    case "cb":
      // Center of Buoyancy: crisp hydrostatic diamond + vertical lift axis
      return (
        <g>
          <polygon points="0,-8 7.5,0 0,8 -7.5,0" fill="var(--eng-stage)" stroke="var(--eng-blue)" strokeWidth={1.6} />
          <polygon points="0,-4.5 4.2,0 0,4.5 -4.2,0" fill="var(--eng-blue)" fillOpacity={0.45} />
          <line x1={0} y1={-11} x2={0} y2={11} stroke="var(--eng-blue)" strokeWidth={1} strokeOpacity={0.75} />
        </g>
      );

    case "cf":
      // Center of Flotation: waterline target circle with extended horizontal axis
      return (
        <g>
          <circle cx={0} cy={0} r={6} fill="var(--eng-stage)" stroke="var(--eng-teal)" strokeWidth={1.5} />
          <circle cx={0} cy={0} r={2} fill="var(--eng-teal)" />
          <line x1={-12} y1={0} x2={12} y2={0} stroke="var(--eng-teal)" strokeWidth={1.2} />
          <line x1={0} y1={-8.5} x2={0} y2={8.5} stroke="var(--eng-teal)" strokeWidth={1} strokeOpacity={0.7} />
        </g>
      );

    case "pin":
      // Structural pin support: triangle apex at (0, 0), hinge ring, and hatched ground plate beneath
      return (
        <g>
          <polygon points="0,0 -8.5,13 8.5,13" fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.5} strokeLinejoin="round" />
          <line x1={-12} y1={13} x2={12} y2={13} stroke="var(--eng-primary)" strokeWidth={1.5} />
          <path d="M -9 13 L -12 17 M -4 13 L -7 17 M 1 13 L -2 17 M 6 13 L 3 17 M 11 13 L 8 17" stroke="var(--eng-muted)" strokeWidth={1.1} />
          <circle cx={0} cy={0} r={2.6} fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.5} />
        </g>
      );

    case "roller":
      // Structural roller support: triangle + twin roller circles over ground line
      return (
        <g>
          <polygon points="0,0 -8,11 8,11" fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.5} strokeLinejoin="round" />
          <circle cx={-4.5} cy={13.8} r={2.3} fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.3} />
          <circle cx={4.5} cy={13.8} r={2.3} fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.3} />
          <line x1={-12} y1={16.5} x2={12} y2={16.5} stroke="var(--eng-primary)" strokeWidth={1.5} />
          <path d="M -9 16.5 L -12 20 M -4 16.5 L -7 20 M 1 16.5 L -2 20 M 6 16.5 L 3 20 M 11 16.5 L 8 20" stroke="var(--eng-muted)" strokeWidth={1.1} />
          <circle cx={0} cy={0} r={2.4} fill="var(--eng-stage)" stroke="var(--eng-primary)" strokeWidth={1.5} />
        </g>
      );

    case "fixed":
      // Cantilever fixed wall support centered at (0, 0) along Y axis
      return (
        <g>
          <line x1={0} y1={-14} x2={0} y2={14} stroke="var(--eng-primary)" strokeWidth={2.2} />
          <path
            d="M 0 -12 L -6 -7 M 0 -6 L -6 -1 M 0 0 L -6 5 M 0 6 L -6 11 M 0 12 L -6 16"
            stroke="var(--eng-muted)"
            strokeWidth={1.2}
          />
        </g>
      );

    case "pivot":
      return (
        <g>
          <circle cx={0} cy={0} r={5.5} fill="var(--eng-stage)" stroke="var(--eng-amber)" strokeWidth={1.6} />
          <circle cx={0} cy={0} r={2} fill="var(--eng-amber)" />
        </g>
      );

    case "dot":
      return (
        <g>
          <circle cx={0} cy={0} r={5} fill="var(--eng-stage)" fillOpacity={0.85} />
          <circle cx={0} cy={0} r={3.2} fill="var(--eng-primary)" />
        </g>
      );

    case "section-cut":
      // Architectural/engineering section cutting-plane arrow
      return (
        <g>
          <line x1={-10} y1={0} x2={10} y2={0} stroke="var(--eng-amber)" strokeWidth={2.2} strokeDasharray="6 2" />
          <line x1={0} y1={0} x2={0} y2={-13} stroke="var(--eng-amber)" strokeWidth={1.6} />
          <polygon points="0,-16 -4,-9 4,-9" fill="var(--eng-amber)" />
        </g>
      );

    case "weld":
      // Fillet weld symbol on reference leader
      return (
        <g>
          <line x1={0} y1={0} x2={10} y2={-10} stroke="var(--eng-amber)" strokeWidth={1.3} />
          <line x1={10} y1={-10} x2={28} y2={-10} stroke="var(--eng-amber)" strokeWidth={1.3} />
          <polygon points="14,-10 14,-18 22,-10" fill="none" stroke="var(--eng-amber)" strokeWidth={1.3} strokeLinejoin="round" />
          <circle cx={0} cy={0} r={2} fill="var(--eng-amber)" />
        </g>
      );
  }
}
