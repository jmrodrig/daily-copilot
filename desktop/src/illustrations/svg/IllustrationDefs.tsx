import type { HatchPattern, IllustrationDatum } from "../schema/scene";

export interface IllustrationDefIds {
  arrowForce: string;
  arrowReaction: string;
  arrowVelocity: string;
  arrowMoment: string;
  arrowDimStart: string;
  arrowDimEnd: string;
  arrowLeader: string;
  hatch: Record<Exclude<HatchPattern, "none">, string>;
  datumFill: (datumId: string) => string;
}

/** Sanitize React `useId()` into a valid SVG id prefix safe inside `url(#...)`. */
export function makeDefIds(rawPrefix: string): IllustrationDefIds {
  const p = rawPrefix.replace(/[^a-zA-Z0-9_-]/g, "_");
  return {
    arrowForce: `${p}_arr_force`,
    arrowReaction: `${p}_arr_reaction`,
    arrowVelocity: `${p}_arr_velocity`,
    arrowMoment: `${p}_arr_moment`,
    arrowDimStart: `${p}_arr_dim_s`,
    arrowDimEnd: `${p}_arr_dim_e`,
    arrowLeader: `${p}_arr_leader`,
    hatch: {
      steel: `${p}_h_steel`,
      aluminum: `${p}_h_aluminum`,
      composite: `${p}_h_composite`,
      timber: `${p}_h_timber`,
      concrete: `${p}_h_concrete`,
      fluid: `${p}_h_fluid`,
    },
    datumFill: (datumId: string) => `${p}_df_${datumId.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
  };
}

/**
 * Per-instance `<defs>` scoped by `useId()` so multiple illustrations in Chat, Notes, and Whiteboards
 * never collide on marker, hatch pattern, or datum gradient IDs.
 */
export function IllustrationDefs({ ids, datums = [] }: { ids: IllustrationDefIds; datums?: IllustrationDatum[] }) {
  return (
    <defs>
      {/* Vector arrowheads (sized in userSpaceOnUse pixels so strokes stay crisp under vector-effect) */}
      <marker id={ids.arrowForce} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 1 1.8 L 9 5 L 1 8.2 L 2.8 5 Z" fill="var(--eng-amber)" />
      </marker>
      <marker id={ids.arrowReaction} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 1 1.8 L 9 5 L 1 8.2 L 2.8 5 Z" fill="var(--eng-teal)" />
      </marker>
      <marker id={ids.arrowVelocity} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 1 1.8 L 9 5 L 1 8.2 L 2.8 5 Z" fill="var(--eng-blue)" />
      </marker>
      <marker id={ids.arrowMoment} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="8.5" markerHeight="8.5" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 1 2 L 9 5 L 1 8 L 2.6 5 Z" fill="var(--eng-violet)" />
      </marker>

      {/* Dimension arrowheads */}
      <marker id={ids.arrowDimEnd} viewBox="0 0 10 8" refX="9" refY="4" markerWidth="8" markerHeight="6.5" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 0.5 1 L 9.5 4 L 0.5 7 L 2.2 4 Z" fill="var(--eng-teal)" />
      </marker>
      <marker id={ids.arrowDimStart} viewBox="0 0 10 8" refX="1" refY="4" markerWidth="8" markerHeight="6.5" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M 9.5 1 L 0.5 4 L 9.5 7 L 7.8 4 Z" fill="var(--eng-teal)" />
      </marker>
      <marker id={ids.arrowLeader} viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse">
        <circle cx="4" cy="4" r="2.2" fill="var(--eng-muted)" />
      </marker>

      {/* CAD Material Hatches */}
      <pattern id={ids.hatch.steel} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="var(--eng-primary)" strokeWidth="1" strokeOpacity="0.28" />
      </pattern>

      <pattern id={ids.hatch.aluminum} width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="12" stroke="var(--eng-blue)" strokeWidth="1" strokeOpacity="0.32" />
        <line x1="6" y1="0" x2="6" y2="12" stroke="var(--eng-blue)" strokeWidth="0.8" strokeOpacity="0.24" strokeDasharray="3 3" />
      </pattern>

      <pattern id={ids.hatch.composite} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="9" stroke="var(--eng-violet)" strokeWidth="0.9" strokeOpacity="0.3" />
        <line x1="0" y1="0" x2="9" y2="0" stroke="var(--eng-violet)" strokeWidth="0.9" strokeOpacity="0.22" />
      </pattern>

      <pattern id={ids.hatch.timber} width="14" height="10" patternUnits="userSpaceOnUse">
        <path d="M 0 3 Q 3.5 1.5 7 3 T 14 3" fill="none" stroke="var(--eng-amber)" strokeWidth="0.9" strokeOpacity="0.34" />
        <path d="M 0 8 Q 3.5 6.8 7 8 T 14 8" fill="none" stroke="var(--eng-amber)" strokeWidth="0.8" strokeOpacity="0.22" />
      </pattern>

      <pattern id={ids.hatch.concrete} width="14" height="14" patternUnits="userSpaceOnUse">
        <circle cx="3" cy="3" r="0.8" fill="var(--eng-muted)" fillOpacity="0.45" />
        <circle cx="10" cy="5" r="0.7" fill="var(--eng-muted)" fillOpacity="0.35" />
        <circle cx="6" cy="11" r="0.9" fill="var(--eng-muted)" fillOpacity="0.4" />
        <polygon points="10,10 12.5,12.5 9.5,13" fill="none" stroke="var(--eng-muted)" strokeWidth="0.7" strokeOpacity="0.35" />
      </pattern>

      <pattern id={ids.hatch.fluid} width="18" height="8" patternUnits="userSpaceOnUse">
        <line x1="1" y1="3" x2="10" y2="3" stroke="var(--eng-datum)" strokeWidth="0.9" strokeOpacity="0.32" />
        <line x1="8" y1="7" x2="17" y2="7" stroke="var(--eng-datum)" strokeWidth="0.9" strokeOpacity="0.22" />
      </pattern>

      {/* Datum fillBelow gradients (e.g., water below DWL) */}
      {datums
        .filter((d) => d.orientation === "horizontal" && d.fillBelow)
        .map((d) => {
          const color = d.fillBelow?.color || "var(--eng-datum)";
          const opTop = d.fillBelow?.opacityTop ?? 0.22;
          const opBot = d.fillBelow?.opacityBottom ?? 0.03;
          return (
            <linearGradient key={d.id} id={ids.datumFill(d.id)} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={opTop} />
              <stop offset="100%" stopColor={color} stopOpacity={opBot} />
            </linearGradient>
          );
        })}
    </defs>
  );
}
