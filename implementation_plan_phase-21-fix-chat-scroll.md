# Implementation Plan: Fix Chat Panel Compositor Scroll Snap-Back & Scroll UX (`phase-21-fix-chat-scroll`)

**Task ID:** `phase-21-fix-chat-scroll`  
**Git Branch:** `phase-21-inventor-vault-cad`  
**Architect & Reviewer:** Nero (Google Antigravity)  
**Sole UI Developer:** Iris (Claude Opus 5.6 via Claude Code CLI)

---

## 1. Context & Branch Invariants

1. **Branch:** Stay on the current branch `phase-21-inventor-vault-cad`. Do **not** checkout another branch, stash, commit, merge, or push.
2. **Preserve existing uncommitted Phase 21 changes:** Do **not** touch, revert, or modify `CLAUDE.md`, `GEMINI.md`, `docs/AGENT_SETUP.md`, `docs/AGENT-SETUP.md`, `docs/ASSISTANT_ARCHITECTURE.md`, `backend/*`, `scripts/*`, `desktop/src/pages/SpacePreferences.tsx`, `desktop/tests/cad-vault-assistant.spec.ts`, or existing CAD mode / `VaultCheckinCard` / CAD tool label code inside `desktop/src/components/CopilotChat.tsx`.
3. **Dev Server Inactivity Rule:** Neither `uvicorn` (port `8000`) nor `vite` (port `5173`) may be running while editing files. After finishing edits and running `npm run typecheck` + `npm run build`, start only a temporary `vite preview --port 5173 --strictPort` for Playwright QA and screenshot capture, and stop it before exiting.
4. **Scope:** Edits are strictly limited to `desktop/` (`Layout.tsx`, `CopilotChat.tsx`, `index.css`, new `desktop/tests/chat-scroll.spec.ts`, and screenshots in `desktop/screenshots/`).

---

## 2. Root Cause Summary

The user reported that mouse-wheel scrolling in the Co-pilot chat panel stopped partway down (`scrollTop ≈ 271px`) even though ~400px of empty scrollbar track remained below the thumb; pressing `PageDown` scrolled past that point, but the very next mouse-wheel scroll immediately snapped back up to `~271px`; and reloading the page resolved it.

This is a Chromium/Edge compositor (`cc::ScrollNode`) stale `max_scroll_offset` + scroll-anchoring desync triggered by the current DOM/scroll structure:

1. `desktop/src/components/CopilotChat.tsx` (line 1893) places `overflow-y-auto` directly on a `flex-col` container (`flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto`) whose flex children rapidly grow during 20ms `payoutReply` ticks and swap simultaneously (`LiveActivityCard` unmounting while the completed assistant turn + `<details open>` `EditCard` mounts).
2. Default `overflow-anchor: auto` interacts poorly with dynamically swapped chat turns and `<details>` elements.
3. `bottomRef.current?.scrollIntoView({ block: "end" })` (line 1071) fires on every `liveProgress` tick (up to 50 Hz), traverses ancestor scroll containers, fights the user if they scroll up, and stops ~10px short of the bottom padding (`py-2.5`).
4. `desktop/src/components/Layout.tsx` (line 259) wraps `<CopilotChat>` in a block `<div className={chatOpen ? "min-h-0 flex-1" : "hidden"}>` relying on `h-full` inside a flex item.
5. Secondary scroll UX issues confirmed in Edge Playwright:
   - The `8px` scrollbar (`4px` visible thumb) in `desktop/src/index.css` competes with Windows' non-maximized right-edge window-resize grab zone.
   - `Diff`'s `max-h-80` `<pre>` inside pending `EditCard` traps ~15 mouse-wheel notches right before `Approve`/`Reject`.
   - The chat header, linked-notes bar, and composer lack `shrink-0`.
   - The auto-growing composer `<textarea>` has no `max-h-*` cap.

---

## 3. Exact UI Specification (Owned by Iris)

Audit visual hierarchy, contrast, typography, and tokens against `docs/COMPANION_APP_DESIGN_BRIEF.md` (and `desktop/public/styles/brand.css`).

### 3.1 `desktop/src/components/Layout.tsx` (line 259)
Change:
```tsx
<div className={chatOpen ? "min-h-0 flex-1" : "hidden"}>
```
to:
```tsx
<div className={chatOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
```

### 3.2 `desktop/src/components/CopilotChat.tsx`

1. **Root section (line 1722):**
   Change `<section aria-label="Ask the knowledge base" className="flex h-full min-h-0 flex-col">` to:
   ```tsx
   <section aria-label="Ask the knowledge base" className="flex h-full min-h-0 flex-1 flex-col">
   ```

2. **Shrink protection on non-scrolling chrome:**
   Add `shrink-0` to:
   - The header bar (`line 1723`).
   - The linked-notes bar (`line 1871`).
   - The composer container (`line 1993`, `data-testid="chat-composer"`).

3. **Cap auto-growing composer `<textarea>` (lines 1078–1095 and line 2299):**
   - Add `max-h-40` (160px) to the textarea classes.
   - Update the `useLayoutEffect` resize adjustment so that it caps height at `160` px and enables internal vertical scrolling (`overflow-y-auto` when `el.scrollHeight > 160` or `multiline`) instead of growing without bound and crushing the message list.

4. **Decouple the scroll container from the flex column (line 1893):**
   Wrap the message viewport in `<div className="relative flex min-h-0 flex-1 flex-col">`.
   Inside it, make the scroll container a plain block element (`display: block` / `LayoutBlockFlow`) — **NOT** `display: flex`:
   ```tsx
   <div
     ref={scrollRef}
     data-testid="chat-messages-scroll"
     onScroll={handleMessagesScroll}
     className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none] px-3.5 py-2.5 text-xs"
   >
     <div ref={contentRef} className="flex flex-col gap-2.5">
       {/* empty state, activeThread entries, LiveActivityCard, error */}
     </div>
   </div>
   ```

5. **Replace `bottomRef.current?.scrollIntoView({ block: "end" })` (line 1071) with direct, non-fighting scroll management:**
   - Track `scrollRef = useRef<HTMLDivElement>(null)`, `contentRef = useRef<HTMLDivElement>(null)`, `pinnedToBottomRef = useRef(true)`, and `const [showScrollToBottom, setShowScrollToBottom] = useState(false)`. (Remove `bottomRef` if unused.)
   - `scrollToBottom(behavior: ScrollBehavior = "auto")`: sets `pinnedToBottomRef.current = true`, `setShowScrollToBottom(false)`, and scrolls `scrollRef.current` directly:
     - When `behavior === "auto"`: `el.scrollTop = el.scrollHeight;`
     - Otherwise: `el.scrollTo({ top: el.scrollHeight, behavior });`
     This reaches the true bottom including `py-2.5` padding without scrolling ancestor containers.
   - `handleMessagesScroll()`:
     ```ts
     const el = scrollRef.current;
     if (!el) return;
     const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
     const atBottom = dist <= 48;
     pinnedToBottomRef.current = atBottom;
     setShowScrollToBottom(!atBottom && el.scrollHeight > el.clientHeight + 48);
     ```
   - When switching threads (`activeThread?.id` changes), changing space (`spaceId`), or sending a new turn (`sendTurn`): set `pinnedToBottomRef.current = true` and scroll to bottom.
   - In `useLayoutEffect([entries, sending, liveProgress, activeThread?.id])`: if `pinnedToBottomRef.current` is `true`, set `scrollRef.current.scrollTop = scrollRef.current.scrollHeight`.
   - Attach a `ResizeObserver` on `contentRef.current` and `scrollRef.current`: whenever size changes (async tables, KaTeX, images, `<details>` toggle, `EditCard` mount, pane resize), if `pinnedToBottomRef.current` is `true`, keep `el.scrollTop = el.scrollHeight`; otherwise recompute `showScrollToBottom` using the same distance threshold (`48`).
   - Render a floating **"Jump to bottom"** button inside the `relative` wrapper (`absolute bottom-3 right-4 z-10`) when `showScrollToBottom` is `true`:
     - `data-testid="chat-scroll-to-bottom"`
     - `aria-label="Scroll to bottom"`
     - `type="button"`
     - On click: `scrollToBottom("smooth")` (or `"auto"` if user prefers reduced motion).
     - Styled to match `docs/COMPANION_APP_DESIGN_BRIEF.md` dark-mode ink/brass tokens (e.g., high-contrast pill with `bg-surface-raised/95`, `border border-border-strong`, `text-text-primary`, hover border/text brass accent, subtle shadow, crisp chevron-down SVG + label `Jump to bottom`).

6. **`Diff` inside `EditCard` (line 3094):**
   Change:
   ```tsx
   <pre className="max-h-80 overflow-auto py-1 font-mono text-xs leading-5">
   ```
   to:
   ```tsx
   <pre className="max-h-56 overflow-auto overscroll-y-auto py-1 font-mono text-xs leading-5">
   ```
   This reduces the nested scroll trap while preserving full diff inspection; combined with the floating **Jump to bottom** button, users can always reach `Approve`/`Reject` immediately.

### 3.3 `desktop/src/index.css` (lines 111–127)
Widen `::-webkit-scrollbar` from `width: 8px; height: 8px;` to `width: 10px; height: 10px;` (preserving `border: 2px solid transparent; background-clip: content-box;` -> `6px` visible thumb, expanding to `border: 1px solid transparent` on hover) so grabbing the right-edge chat scrollbar on non-maximized Windows windows is reliable.

---

## 4. Playwright QA & Mandatory Screenshots

### 4.1 New test file: `desktop/tests/chat-scroll.spec.ts`
Mock API routes (no live backend dependency) and verify:
1. Scroll container `[data-testid="chat-messages-scroll"]` computed styles: `display === "block"`, `overflowY === "auto"`, `overflowAnchor === "none"`, `overscrollBehaviorY === "contain"`, and height bounded within the viewport.
2. Streaming turn (`LiveActivityCard` -> `payoutReply` -> completed assistant turn + pending `EditCard` with a large diff) settles cleanly at the true bottom (`scrollHeight - clientHeight - scrollTop <= 2`) with `Approve` and `Reject` visible in viewport.
3. Scrolling up via mouse wheel stays at the scrolled-up position without snapping back, displays `[data-testid="chat-scroll-to-bottom"]`, and clicking it scrolls cleanly to the true bottom and hides the button.
4. Pressing `PageDown` to scroll down followed by mouse wheel up and down scrolls incrementally from the `PageDown` position and never snaps back to an earlier offset.
5. Long multi-line text in the composer `<textarea>` caps at `<= 164px` height so the message list remains scrollable.

### 4.2 Mandatory screenshots
Capture in `desktop/screenshots/`:
- `desktop/screenshots/chat-scroll-bottom-editcard.png` (settled at true bottom showing the completed reply, `EditCard` diff, `Approve` / `Reject` buttons, and composer)
- `desktop/screenshots/chat-scroll-jump-button.png` (scrolled up with the floating `Jump to bottom` button visible)

---

## 5. Automated QA Checklist

1. In `desktop/`:
   - `npm run typecheck`
   - `npm run build`
2. Start a temporary `vite preview --port 5173 --strictPort` (only for Playwright verification).
3. Run:
   ```powershell
   npx playwright test tests/chat-scroll.spec.ts tests/chat-history-sync.spec.ts tests/chat-attachments.spec.ts tests/cad-vault-assistant.spec.ts tests/note-auto-refresh-and-payout.spec.ts
   ```
4. Stop the temporary `vite preview` server before exiting and confirm port `5173` (and `8000`) are not listening.

---

## 6. Manual User-Driven Testing Plan

1. Start dev servers via `start_tray.cmd` (or `start.cmd`) and hard-reload (`Ctrl+Shift+R`) the app in Edge/Chrome.
2. Open `R5301 / Weight and trim.md` and open the active chat thread (or send a prompt in `Ask first` mode that produces a long table reply + pending note edit diff).
3. Verify:
   - Chat automatically settles at the very bottom showing the full `EditCard` and `Approve` / `Reject` buttons.
   - Scrolling up with the mouse wheel stays scrolled up smoothly, and the floating **Jump to bottom** pill appears at the bottom-right of the chat list.
   - Scrolling down with the mouse wheel, dragging the wider right-edge scrollbar, or clicking **Jump to bottom** reaches the very bottom smoothly.
   - Scrolling down with `PgDown` and then scrolling up/down with the mouse wheel continues smoothly from the current position without snapping back.
   - Entering many lines into the chat composer caps its height cleanly instead of squeezing the messages list off-screen.
