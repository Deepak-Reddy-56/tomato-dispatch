# Tomato Live design system

## Purpose
Four task-focused web workspaces share a visual language but prioritize different work:
customers discover kitchens and order, restaurants prepare food and maintain menus,
riders manage location and deliveries, and admins review applications and orders.
The evaluation control room and API documentation remain separate.

## Visual direction
Editorial food photography meets a calm operations console. A warm off-white
canvas, cream-white panels, deeply muted forest navigation, tomato-red primary
actions, and dark neutral body text are all assigned consistent roles. The
customer's hero and login use one original editorial food photograph; it is
illustrative brand imagery, not a photo of any listed restaurant or menu item.

- Background: `#f5f3ee`; surface: `#fffdf9`; ink: `#292721`.
- Primary action: `#bc3325`; hover: `#94271c`; navigation: `#2b382f`.
- Secondary ink: `#625d54`; border: `#ded9cf`; success: `#20583f`.
- System sans-serif stack; no network font requests. Tight headline tracking,
  readable labels, and tabular numerals for operational data.
- Use dividers and grouped metrics rather than individual decorative cards.
  Primary action, evidence and state belong together.
- Mobile: compact navigation, single-column work areas, obvious keyboard focus,
  minimum 42px action targets and no horizontal scroll at 320px.
- Short, interruptible press and hover transitions; honor reduced motion.
- The password reveal control labels the next action for screen readers;
  registration uses native radio/checkbox inputs and server validation.

## Assets and AI usage
`frontend/src/assets/food-editorial.webp` is an original AI-generated
editorial food photograph created for Tomato, compressed to WebP and served
same-origin by the existing Vite/Fastify build. No third-party tracking,
remote image requests, or commercial API key are needed. Emil Kowalski,
Impeccable and Taste design guidance informed styling and interaction.
No runtime generative image API is used.

Do not fabricate order counts, estimated delivery promises, star ratings,
restaurant food images or partner verification. Display missing data honestly.

## Planned application redesign (deferred)

- Replace long single-page role dashboards with task-focused routes: restaurant orders, menu, promotions, analytics and settings; customer discovery, cart, orders and support; rider offers and deliveries; admin operations and account review.
- Redesign desktop navigation and compact mobile navigation with active destinations, clear hierarchy and appropriate back navigation.
- Improve native dropdown presentation with accessible, keyboard-operable selectors (searchable item selection where useful), consistent form controls and empty/error states.
- Add smooth in-page scrolling for relevant anchors and transitions while honoring reduced-motion preferences; preserve scroll/focus when changing routes.
- Validate responsive layouts, touch targets and keyboard navigation across all roles. Keep these visual changes separate from the currency/availability follow-up.
