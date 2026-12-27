import type { Role } from "./api";

const paths: Record<string, string> = {
  explore: "M3 10 12 3l9 7v10H3z M9 20v-7h6v7", deals: "M3 4h9l9 9-8 8-10-10z M7 8h.01",
  cart: "M3 4h2l2.5 11h11L21 7H6 M9 20h.01 M18 20h.01",
  orders: "M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6",
  support: "M4 4h16v13H9l-5 4z M9 9h6 M9 13h3",
  menu: "M4 3v8a3 3 0 0 0 6 0V3 M7 3v18 M17 3c-3 3-3 8-1 10h3 M19 3v18",
  promotions: "M3 4h9l9 9-8 8-10-10z M7 8h.01",
  analytics: "M3 3v18h18 M7 16v-5 M12 16V6 M17 16V9",
  pickup: "M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 0 1 16 0z M12 10h.01",
  shift: "M12 3v9 M5 5a9 9 0 1 0 14 0",
  offers: "M4 4h16v13H9l-5 4z M8 9h8 M8 13h5",
  route: "M5 4h.01 M19 20h.01 M5 4h10a4 4 0 0 1 0 8H9a4 4 0 0 0 0 8h10",
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4",
  back: "M19 12H5 M11 6l-6 6 6 6", next: "M5 12h14 M13 6l6 6-6 6",
  plus: "M12 5v14 M5 12h14", minus: "M5 12h14", check: "M5 12.5l4.5 4.5L19 7.5",
  camera: "M4 7h3l2-3h6l2 3h3v12H4z M12 9.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
  locate: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z M12 2v4 M12 18v4 M2 12h4 M18 12h4",
  print: "M7 9V3h10v6 M7 17H4V9h16v8h-3 M7 14h10v7H7z",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  "eye-off": "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M4 4l16 16",
  close: "m6 6 12 12M18 6 6 18",
  applications: "M3 21v-3a6 6 0 0 1 12 0v3 M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8 M18 8v8 M14 12h8",
};
/** Shared line icon set. `size` is in CSS pixels. */
export function NavIcon({ name, size = 22 }: { name: string; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] ?? paths.overview}/></svg>;
}
/** [accessible label, route segment, short label for the mobile bar] */
export const destinations: Record<Role, readonly (readonly [string, string, string])[]> = {
  customer: [["Explore","explore","Explore"],["Deals","deals","Deals"],["Cart","cart","Cart"],["Your orders","orders","Orders"],["Support","support","Support"]],
  restaurant: [["Kitchen orders","orders","Orders"],["Menu","menu","Menu"],["Promotions","promotions","Promotions"],["Sales analytics","analytics","Sales"],["Pickup location","pickup","Pickup"]],
  rider: [["Current shift","shift","Shift"],["Incoming offers","offers","Offers"],["Planned route","route","Route"],["Deliveries","orders","Deliveries"]],
  admin: [["Overview","overview","Overview"],["Applications","applications","Applications"],["Orders","orders","Orders"]],
};
