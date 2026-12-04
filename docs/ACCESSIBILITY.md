# Accessibility and comfort — what ITop Med follows and how it is checked

Doctors, nurses and cashiers use ITop Med for hours a day on old PCs, tablets
and phones, often with tired eyes, gloves or one hand. Patients use the portal
and the Telegram Mini App on any phone. The bar is **WCAG 2.2 level AA**, plus
the platform rules that the most-used systems hold their own apps to.

## Sources and what we took from each

| Source | Rule we apply |
|---|---|
| [W3C — What's new in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/) | 2.4.11 Focus Not Obscured: a focused field never hides under the sticky header or the sticky save/next bars (`scroll-padding` in `globals.css`). 2.5.8 Target Size: every pointer target ≥ 24×24 px; our controls are 40–44 px. 2.5.7 Dragging: everything that drags also has buttons. 3.3.8 Accessible Authentication: login + password only, no puzzles. 3.3.7 Redundant Entry: the visit sheet fills what the clinic already knows (measurements, previous diagnosis). |
| [W3C — Understanding Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow) | Every screen works at 320 CSS px (a 1280 px window at 400 % zoom) without sideways page scroll; wide tables become cards on phones. |
| [Apple HIG — Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility) | Hit targets 44×44 pt; contrast 4.5:1 for text up to 17 pt; text can grow to 200 %; check contrast in light **and** dark; honour *Increase Contrast*. |
| [Samsung One UI — Layout and typography](https://developer.samsung.com/one-ui/accessibility/layout-and-typo.html) | Text resizable to 200 % without losing content; leave spare room so larger text does not truncate; large touch areas with spacing; important actions within thumb reach (sticky bottom bars, phone tab bar). |
| [Microsoft — Contrast themes](https://learn.microsoft.com/windows/apps/design/accessibility/high-contrast-themes) · [MDN `forced-colors`](https://developer.mozilla.org/docs/Web/CSS/@media/forced-colors) | Windows contrast themes remove backgrounds: controls and cards keep a system-coloured edge, focus uses `Highlight`, charts keep their colours. |
| [MDN — Media queries for accessibility](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Media_queries/Using_for_accessibility) · [web.dev — Motion](https://web.dev/learn/accessibility/motion) | `prefers-reduced-motion` stops animations; `prefers-contrast: more` darkens secondary text and borders and underlines links. |
| [Telegram — Mini Apps](https://core.telegram.org/bots/webapps) | Use Telegram's theme colours and safe-area insets; content never runs under Telegram's own buttons (`TelegramViewport`). |
| [Primer (GitHub) — Forms](https://primer.style/ui-patterns/forms/overview) | Every invalid field says why and how to fix it, in text, next to the field; no browser-native validation bubbles. |
| [NIST IR 7804 — EHR usability](https://www.nist.gov/document/nistir-7804pdf) | Protect against use errors (allergy screen before any prescription, confirmation for overrides); fewer clicks for ordering medicines (quick treatment, one click). |

## What the app gives every user

- **Text size** (account menu → *Matn o'lchami*): normal, large (112.5 %), extra
  large (125 %). All font sizes are in `rem`, so text, controls and spacing grow
  together and phone layouts reflow. Browser zoom to 200 % also works.
- **Light / dark / system** appearance, and the OS *Increase Contrast*,
  *Reduce Motion* and Windows contrast themes are honoured automatically.
- **Keyboard**: visible 3 px focus ring everywhere, skip link to the content,
  `Ctrl/⌘ K` search, `Ctrl+Enter` finishes a visit, `Esc` closes menus.
- **Screen readers and voice control**: icon-only controls have names; a
  control's visible text is part of its accessible name (WCAG 2.5.3 — "click
  Test Shifokor" works by voice); no button inside another button.
- **Four languages** for all UI text; clinical record content is never translated.

## How it is checked (run after any UI change)

```bash
npm run app            # or a production build on http://127.0.0.1:3000
ITM_AUDIT_LOGIN=… ITM_AUDIT_PASSWORD=… npm run ui:audit -- --slug <clinic> --a11y
ITM_AUDIT_LOGIN=… ITM_AUDIT_PASSWORD=… npm run ui:audit -- --slug <clinic> --text xl --light-only
```

- `ui:audit` — every screen at phone, tablet and desktop, light and dark: text
  spilling out of its box, anything off screen, sideways page scroll.
- `--a11y` — also runs [axe-core](https://github.com/dequelabs/axe-core) with
  the WCAG 2.0 / 2.1 / 2.2 A and AA rules (contrast, names, labels, nesting,
  target size …) on every screen.
- `--text xl` — the same audit with the largest text size.

Automated checks find about half of the problems. Before a release, also try
one real flow (registration → visit → prescription → payment) with the
keyboard only, with the phone's screen reader (VoiceOver / TalkBack), and at
the largest text size.
