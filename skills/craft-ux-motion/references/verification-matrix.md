# UX & Motion Verification Matrix

Before reporting a `craft-ux-motion` pass complete, verify every applicable row in the real running interface and report what was actually tested (never mark unchecked rows as passed).

## 1. Environment & Input Matrix

| Dimension | What to Verify | Pass Criteria |
| :--- | :--- | :--- |
| **Wide Desktop** | Primary layout, hover/press feedback, overlay anchoring | No clipping, balanced spacing, crisp alignment |
| **Narrow / Mobile** | Responsive reflow, drawer/sheet motion, touch hit targets (`>= 44px` / comfortable reach) | No horizontal overflow, no gesture conflict, soft keyboard does not cover active input |
| **Light & Dark Themes** | Contrast, elevation shadows, borders, skeleton/loading states, focus rings | No washed-out gray text, no white flashes during transitions |
| **Keyboard Flow** | `Tab` focus order, visible focus ring, `Esc` dismiss, `Enter` submit | Focus never gets trapped or jumps scroll unexpectedly |
| **Reduced Motion** | Enable `prefers-reduced-motion: reduce` (OS or DevTools emulation) | Spatial slides/scales/bounces degrade cleanly to instant or minimal opacity transitions; no broken state callbacks waiting on `transitionend` |
| **Interruptibility** | Rapidly toggle, re-open mid-close, or switch tabs mid-animation | State settles cleanly on the latest user intent without flicker or stuck overlays |

## 2. Before / After Report Template

Include a concise summary when delivering a polish pass:

```markdown
### UX & Motion Polish Summary
- **Scope**: Targeted (<flow>) | Full-Product
- **Static Pre-Scan Delta**:
  - `transition-all`: X -> Y
  - `layout-thrashing-transition`: X -> Y
  - `missing-reduced-motion`: Yes/No -> Resolved
  - `icon-button-missing-label`: X -> Y
- **Key User-Visible Changes**:
  1. <What felt broken/abrupt before -> how it feels/works now>
- **Verified Matrix**: Desktop / Narrow / Light & Dark / Keyboard / Reduced Motion / Interruptibility (mark any untested item explicitly)
```
