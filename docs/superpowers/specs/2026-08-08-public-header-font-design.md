# Public Header Authentication and Vietnamese Font Design

## Goal

Correct the public navigation so it reflects the authenticated learner and replace the mixed-glyph display font with one Vietnamese-safe family across the web application.

## Public header behavior

`PublicLayout` reads the existing Pinia authentication store. The router bootstrap remains the sole session-restoration boundary; the layout does not make another refresh request.

- While the authenticated session is available, the guest actions are absent.
- An authenticated learner sees their display name and a `Vào học` action linking to the existing `dashboard` route.
- A guest sees the existing `Đăng nhập` and `Bắt đầu học` actions.
- The header reacts to login, registration, refresh restoration, and logout through the store's existing reactive state.
- The authenticated display name is rendered as text only and remains usable on the current mobile breakpoint.

## Typography

Use `Be Vietnam Pro` as the single application font family because it contains Vietnamese glyphs and the required 400, 600, and 700 weights.

- Replace the Caprasimo and Figtree font packages and imports with Be Vietnam Pro.
- Point both `--hz-font-heading` and `--hz-font-body` at `Be Vietnam Pro` with system fallbacks.
- Body copy uses weight 400, supporting text and controls use 600 where already requested, and headings use 700.
- Preserve the dedicated Chinese-character fallback stack used by study cards; the change targets Vietnamese/application typography, not Hanzi glyph rendering.
- Retain existing layout, sizing, colors, and spacing except where a heading's explicit weight must change from 400 to 700.

## Accessibility and failure behavior

- Links retain semantic navigation and keyboard focus behavior.
- Authenticated and guest actions are mutually exclusive, avoiding duplicate or misleading navigation.
- System sans-serif remains the fallback if the bundled font cannot load.
- No user data other than the already-public display name is added to the header.

## Verification

- Component tests mount `PublicLayout` with a real Pinia store and router, proving guest and authenticated states separately.
- Tests prove the authenticated action targets `dashboard` and the guest-only labels are absent after login state is applied.
- A typography contract test verifies Be Vietnam Pro imports/tokens and rejects Caprasimo/Figtree residue.
- Run the focused web tests, full web suite, typecheck, lint, and production build.
- Rebuild the Docker web image and visually verify the landing header and Vietnamese hero heading in the running application.

## Out of scope

- Redesigning the navigation structure or authenticated `AppLayout`.
- Changing Chinese-character fonts or stroke-practice rendering.
- Adding a logout control to the public header.
