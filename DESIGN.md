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

## Task navigation and photo-led menus

- Compact icon dock with expanding hover/focus labels and clear active destination; mobile bottom navigation shows all labels.
- Separate role pages use familiar task controls, not long scrolling dashboards. Preserve rider GPS and customer cart while navigating.
- Discover shows the existing illustrative food artwork and authentic uploaded dish images when a kitchen has them. Menu features a manually controlled circular photo carousel with real prices; unavailable/missing photos are handled honestly.
- Restaurant photo editing uses native file selection, secure server conversion, and inline feedback. Sales chart data and exact values are rendered from the existing analytics API.
- Receipt uses CSS paper reveal, reduced-motion support and print-only actual paid order details.

- A single 50–54px bottom-right assistant button is available to customers and restaurants. The non-modal panel opens on demand, respects the mobile dock and sticky cart, minimizes when navigating, keeps the latest response in memory, and is excluded from printing. No new chat library, polling, or provider calls on open.

- Live tracking and the control room share an original 3D-style helmeted courier on a red scooter with a delivery backpack (192 × 192 transparent WebP), a responsive canvas map, and clearly labeled pickup and dropoff points. Street tiles default on for synthetic demo sessions, remain opt-in for signed-in users, include attribution, and degrade to the coordinate preview; rider animation interpolates between confirmed locations and respects reduced-motion preferences. The synthetic console uses five bundled real-road corridors and solid road paths; replay preserves bends between acknowledged pings, without modifying real GPS or dispatch.


## Evaluation walkthrough

The default multi-rider demo places three restaurants and riders in distinct
Bengaluru neighborhoods. A large map is the primary surface, with an all-zones
view and one-click rider focus. Route colors match rider controls and compact
order groups. Pickup/dropoff labels are visible in focused views rather than
overloading the city overview. The walkthrough steps and verified session
result panel are adjacent; planned stops/offers are expandable and diagnostics
remain secondary. Keep viewport-fit and color labels redundant, preserve
manual and automatic flows, and never substitute visual simulation for
authenticated API results.
