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
  applications: "M3 21v-3a6 6 0 0 1 12 0v3 M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8 M18 8v8 M14 12h8",
};
export function NavIcon({ name }: { name: string }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name] ?? paths.overview}/></svg>;
}
export const destinations: Record<Role, readonly (readonly [string,string])[]> = {
  customer: [["Explore","explore"],["Deals","deals"],["Cart","cart"],["Your orders","orders"],["Support","support"]],
  restaurant: [["Kitchen orders","orders"],["Menu","menu"],["Promotions","promotions"],["Sales analytics","analytics"],["Pickup location","pickup"]],
  rider: [["Current shift","shift"],["Incoming offers","offers"],["Planned route","route"],["Deliveries","orders"]],
  admin: [["Overview","overview"],["Applications","applications"],["Orders","orders"]],
};
