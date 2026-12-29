// Tokens from shared/design-tokens.json (dark-first; the companion has no light theme).
/** @type {import("tailwindcss").Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: "#0C1216",
        surface: { raised: "#131B21", panel: "#0F171C", active: "#1A252D", hover: "#151F26" },
        border: { DEFAULT: "#25323B", default: "#25323B", light: "#2F3E48", strong: "#34434D" },
        text: { primary: "#E8EEF1", secondary: "#C5D0D6", muted: "#97A5AE", onAccent: "#10161A" },
        accent: { DEFAULT: "#F2B544", primary: "#F2B544", soft: "#F6C96A" },
        danger: "#EF6461",
        teal: "#56C8A8",
        project: { c7801: "#6CB6EA", r5301: "#B7A3F2", p5002: "#56C8A8", neutral: "#6B7A84" },
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', "system-ui", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "monospace"],
      },
      // Nothing below the 12px floor.
      fontSize: { xs: ["12px", "16px"], sm: ["14px", "20px"], base: ["16px", "24px"] },
      spacing: { sat: "var(--sat)", sab: "var(--sab)" },
      keyframes: {
        "sheet-in": { from: { transform: "translateY(24px)", opacity: "0" } },
        "fade-in": { from: { opacity: "0" } },
        "dial-in": { from: { opacity: "0", transform: "translateY(10px) scale(0.96)" } },
        pulse2: { "0%,100%": { opacity: "1" }, "50%": { opacity: "0.35" } },
        "brass-glow": { "0%,100%": { boxShadow: "0 0 0 1.5px rgba(242,181,68,0.75), 0 0 12px 3px rgba(242,181,68,0.5), 0 0 26px 8px rgba(242,181,68,0.24)" }, "50%": { boxShadow: "0 0 0 1.5px rgba(242,181,68,1), 0 0 16px 5px rgba(242,181,68,0.75), 0 0 34px 12px rgba(242,181,68,0.36)" } },
        shimmer: { "0%": { opacity: "0.5" }, "50%": { opacity: "0.9" }, "100%": { opacity: "0.5" } },
      },
      animation: {
        "sheet-in": "sheet-in 180ms ease-out",
        "fade-in": "fade-in 150ms ease-out",
        "dial-in": "dial-in 160ms ease-out backwards",
        pulse2: "pulse2 1.4s ease-in-out infinite",
        "brass-glow": "brass-glow 1.8s ease-in-out infinite",
        shimmer: "shimmer 1.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
