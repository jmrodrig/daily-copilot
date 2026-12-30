import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Page } from "@playwright/test";

/** The numeric budgets for every mobile screen: density.mobile in shared/design-tokens.json (run from mobile/). */
type Density = {
  fontMinPx: number;
  header: { maxHeightPx: number; maxPaddingYPx: number };
  button: { headerMaxHeightPx: number; defaultMaxHeightPx: number; maxPaddingYPx: number; maxPaddingXPx: number };
  input: { maxHeightPx: number; maxPaddingYPx: number; maxPaddingXPx: number; iconLeadMaxPaddingLeftPx: number; minFontPx: number };
  textarea: { maxPaddingYPx: number; maxPaddingXPx: number };
  card: { maxPaddingPx: number; gapPx: number };
  pill: { maxHeightPx: number; maxPaddingXPx: number };
};

export const density: Density = JSON.parse(readFileSync(resolve(process.cwd(), "../shared/design-tokens.json"), "utf8")).density.mobile;

/** Walks the visible DOM and returns one line per breach: `<screen>: <element> <rule> actual X > allowed Y`. */
export async function densityViolations(page: Page, screen: string): Promise<string[]> {
  return page.evaluate(
    ([d, screenName]) => {
      const out: string[] = [];
      const px = (v: string) => parseFloat(v) || 0;
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest("[hidden],[inert]");
      };
      const label = (el: Element) => {
        const h = el as HTMLElement;
        const name = h.getAttribute("data-testid") || h.getAttribute("aria-label") || (h.textContent || "").trim().slice(0, 24) || h.className.toString().slice(0, 40);
        return `<${el.tagName.toLowerCase()} "${name}">`;
      };
      const check = (el: Element, rule: string, actual: number, max: number) => {
        if (actual > max + 0.5) out.push(`${screenName}: ${label(el)} ${rule} actual ${Math.round(actual * 10) / 10}px > allowed ${max}px`);
      };
      const pads = (el: Element) => {
        const cs = getComputedStyle(el);
        return { t: px(cs.paddingTop), b: px(cs.paddingBottom), l: px(cs.paddingLeft), r: px(cs.paddingRight) };
      };
      const height = (el: Element) => el.getBoundingClientRect().height;

      document.querySelectorAll("header").forEach((el) => {
        if (!visible(el)) return;
        const p = pads(el);
        check(el, "header height", height(el), d.header.maxHeightPx);
        check(el, "header padding-y", Math.max(p.t, p.b), d.header.maxPaddingYPx);
        el.querySelectorAll("button").forEach((b) => visible(b) && check(b, "header button height", height(b), d.button.headerMaxHeightPx));
      });
      document.querySelectorAll("[data-card]").forEach((el) => {
        if (!visible(el)) return;
        const p = pads(el);
        check(el, "card padding", Math.max(p.t, p.b, p.l, p.r), d.card.maxPaddingPx);
      });
      document.querySelectorAll("[data-ui-button]").forEach((el) => {
        if (!visible(el)) return;
        const p = pads(el);
        check(el, "button height", height(el), d.button.defaultMaxHeightPx);
        check(el, "button padding-y", Math.max(p.t, p.b), d.button.maxPaddingYPx);
        check(el, "button padding-x", Math.max(p.l, p.r), d.button.maxPaddingXPx);
      });
      const skip = new Set(["checkbox", "radio", "file", "hidden", "range", "color", "button", "submit"]);
      document.querySelectorAll("input, select").forEach((el) => {
        if (!visible(el) || skip.has((el as HTMLInputElement).type)) return;
        const p = pads(el);
        const cs = getComputedStyle(el);
        // An icon or clear button sitting over the field earns the wider side padding.
        const overlaid = !!el.parentElement && [...el.parentElement.children].some((c) => c !== el && getComputedStyle(c).position === "absolute");
        const side = overlaid ? d.input.iconLeadMaxPaddingLeftPx : d.input.maxPaddingXPx;
        check(el, "input height", height(el), d.input.maxHeightPx);
        check(el, "input padding-y", Math.max(p.t, p.b), d.input.maxPaddingYPx);
        check(el, "input padding-x", Math.max(p.l, p.r), side);
        if (px(cs.fontSize) < d.input.minFontPx) out.push(`${screenName}: ${label(el)} input font actual ${px(cs.fontSize)}px < required ${d.input.minFontPx}px (iOS zoom)`);
      });
      document.querySelectorAll("textarea").forEach((el) => {
        if (!visible(el)) return;
        const p = pads(el);
        check(el, "textarea padding-y", Math.max(p.t, p.b), d.textarea.maxPaddingYPx);
        check(el, "textarea padding-x", Math.max(p.l, p.r), d.textarea.maxPaddingXPx);
        if (px(getComputedStyle(el).fontSize) < d.input.minFontPx) out.push(`${screenName}: ${label(el)} textarea font < ${d.input.minFontPx}px`);
      });
      document.querySelectorAll("span[class*='rounded-full']").forEach((el) => {
        if (!visible(el) || !(el.textContent || "").trim()) return;
        const p = pads(el);
        check(el, "pill height", height(el), d.pill.maxHeightPx);
        check(el, "pill padding-x", Math.max(p.l, p.r), d.pill.maxPaddingXPx);
      });
      // The 12px text floor: any visible element that directly holds text.
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const seen = new Set<Element>();
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!el || seen.has(el) || !(n.textContent || "").trim() || el.closest("script,style,svg")) continue;
        seen.add(el);
        if (!visible(el)) continue;
        const size = px(getComputedStyle(el).fontSize);
        if (size < d.fontMinPx) out.push(`${screenName}: ${label(el)} font actual ${size}px < required ${d.fontMinPx}px`);
      }
      return out;
    },
    [density, screen] as const,
  );
}

/** Fails (with every breach listed) when the current screen exceeds the density.mobile budgets. */
export async function assertCompactDensity(page: Page, screen: string) {
  const violations = await densityViolations(page, screen);
  if (violations.length) throw new Error(`Density audit failed (${violations.length}):\n${violations.join("\n")}`);
}
