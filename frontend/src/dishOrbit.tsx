import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { money, type Item } from "./api";
import { MenuPhoto } from "./menuPhoto";
import { MenuPrice } from "./menuPrice";
import { NavIcon } from "./navigation";

/* Adapted from "Food Menu Scroll Carousel" by @kedhareswer on 21st.dev.
   Rebuilt on the Web Animations API with live menu data. It never touches page scrolling. */
const MAX_DISHES = 8;
const SWING = 50;
const ORBIT = { x: 285, y: -450, r: 650, width: 150 };
const REST = [[50, 98], [46, 124], [60, 126], [40, 100]];
const SWEEP = [38, 146];

function bandPath([from, to]: number[]) {
  const outer: string[] = [], inner: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40, angle = (from + (to - from) * t) * Math.PI / 180;
    const half = ORBIT.width / 2 * Math.sin(Math.PI * t) ** .45;
    const point = (r: number) => (ORBIT.x + Math.cos(angle) * r).toFixed(1) + " " + (ORBIT.y + Math.sin(angle) * r).toFixed(1);
    outer.push(point(ORBIT.r + half));
    inner.push(point(ORBIT.r - half));
  }
  return "M" + outer.join("L") + "L" + inner.reverse().join("L") + "Z";
}
/** Splits a name into a light and a heavy line of similar length. */
function titleLines(name: string) {
  const words = name.trim().split(/\s+/);
  let best = 0, longest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const size = Math.max(words.slice(0, i).join(" ").length, words.slice(i).join(" ").length);
    if (size < longest) { longest = size; best = i; }
  }
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}
/** Shrinks a line to the title's fixed width. Very long names wrap inside the same fixed height. */
function fit(line: string, widest: number): CSSProperties {
  const size = Math.min(1, widest / Math.max(1, line.length));
  return size < .42 ? { fontSize: ".42em", whiteSpace: "normal" } : { fontSize: size + "em" };
}
const ease = (t: number) => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;

export function DishOrbit({ items, cart, onAdd }: { items: Item[]; cart: Record<string, number>; onAdd: (id: string) => void }) {
  const dishes = items.filter(item => item.available && item.photo_url).slice(0, MAX_DISHES);
  const count = dishes.length;
  const [chosen, setChosen] = useState(0);
  const index = Math.min(chosen, Math.max(0, count - 1));
  const band = useRef<SVGPathElement>(null), thumbs = useRef<HTMLDivElement>(null);
  const plates = useRef<(HTMLDivElement | null)[]>([]), title = useRef<HTMLDivElement>(null);
  const shown = useRef(0), direction = useRef<1 | -1>(1);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  function go(to: number, way: 1 | -1 = to > index ? 1 : -1) {
    direction.current = way;
    setChosen((to + count) % count);
  }

  useLayoutEffect(() => {
    const from = shown.current, way = direction.current, rest = REST[index % REST.length];
    shown.current = index;
    const strip = thumbs.current, current = strip?.children[index] as HTMLElement | undefined;
    if (strip && current) strip.scrollTo({ left: current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2, behavior: from === index ? "instant" : "smooth" });
    if (from === index || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      band.current?.setAttribute("d", bandPath(rest));
      return;
    }
    const running: Animation[] = [];
    const play = (element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions) => {
      if (element) running.push(element.animate(frames, options));
    };
    play(plates.current[from], [{ visibility: "visible", transform: "none" }, { visibility: "visible", transform: `rotate(${SWING * way}deg)` }],
      { duration: 420, easing: "cubic-bezier(.55, 0, 1, .45)" });
    play(plates.current[index], [{ transform: `rotate(${-SWING * way}deg)` }, { transform: "none" }],
      { duration: 680, delay: 160, fill: "backwards", easing: "cubic-bezier(.16, 1, .3, 1)" });
    const [light, heavy] = title.current?.children ?? [];
    play(light, [{ clipPath: "inset(0 0 0 100%)" }, { clipPath: "inset(0)" }], { duration: 480, delay: 140, fill: "backwards", easing: "cubic-bezier(.16, 1, .3, 1)" });
    play(heavy, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }], { duration: 480, delay: 190, fill: "backwards", easing: "cubic-bezier(.16, 1, .3, 1)" });
    const start = REST[from % REST.length], began = performance.now();
    let frame = requestAnimationFrame(function draw(now) {
      const t = Math.min(1, Math.max(0, (now - began) / 900));
      const [a, b, k] = t < .4 ? [start, SWEEP, ease(t / .4)] : [SWEEP, rest, ease((t - .4) / .6)];
      band.current?.setAttribute("d", bandPath([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]));
      if (t < 1) frame = requestAnimationFrame(draw);
    });
    return () => { cancelAnimationFrame(frame); running.forEach(animation => animation.cancel()); };
  }, [index]);

  if (!count) return null;
  const dish = dishes[index], [light, heavy] = titleLines(dish.name), inCart = cart[dish.id] ?? 0;
  function onKeyDown(event: KeyboardEvent) {
    if (count < 2 || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return;
    event.preventDefault();
    const way = event.key === "ArrowRight" ? 1 : -1;
    go(index + way, way);
  }
  function onPointerUp(event: PointerEvent) {
    const start = swipe.current;
    swipe.current = null;
    if (!start || count < 2) return;
    const x = event.clientX - start.x, way = x < 0 ? 1 : -1;
    if (Math.abs(x) > 40 && Math.abs(x) > Math.abs(event.clientY - start.y) * 1.4) go(index + way, way);
  }
  return (
    <section className="orbit" aria-roledescription="carousel" aria-label="Featured dishes" data-tint={index % 5} onKeyDown={onKeyDown}>
      <div className="orbit-canvas">
        <svg className="orbit-band" viewBox="0 0 960 520" aria-hidden="true"><path ref={band}/></svg>
        <div className="orbit-plates" onPointerDown={event => { swipe.current = { x: event.clientX, y: event.clientY }; }}
          onPointerUp={onPointerUp} onPointerCancel={() => { swipe.current = null; }}>
          {dishes.map((item, i) => <div key={item.id} ref={element => { plates.current[i] = element; }}
            className={"orbit-plate" + (i === index ? " is-current" : "")} aria-hidden={i !== index}><MenuPhoto item={item}/></div>)}
        </div>
        <div className="orbit-copy">
          <h2 className="orbit-title" title={dish.name} aria-label={dish.name}>
            <div ref={title} aria-hidden="true">
              <span className="orbit-light" style={fit(light, 13)}>{light}</span>
              <span className="orbit-heavy" style={fit(heavy, 11)}>{heavy}</span>
            </div>
          </h2>
          <div className="orbit-price"><MenuPrice item={dish}/>
            {!!dish.promotion && <small>You save {money((dish.base_price_cents ?? dish.price_cents) - dish.price_cents)}</small>}</div>
          <div className="orbit-actions">
            <button onClick={() => onAdd(dish.id)}>Add to cart</button>
            {count > 1 && <div className="carousel-controls">
              <button className="secondary" aria-label="Previous dish" onClick={() => go(index - 1, -1)}><NavIcon name="back" size={18}/></button>
              <span aria-live="polite">{index + 1} / {count}</span>
              <button className="secondary" aria-label="Next dish" onClick={() => go(index + 1, 1)}><NavIcon name="next" size={18}/></button>
            </div>}
          </div>
          <p className="orbit-note" role="status">{inCart > 0 ? inCart + " in your cart" : ""}</p>
        </div>
        {count > 1 && <div className="orbit-thumbs" ref={thumbs}>
          {dishes.map((item, i) => <button key={item.id} aria-label={"Show " + item.name} aria-current={i === index || undefined} onClick={() => go(i)}>
            <img src={item.photo_url!} alt="" loading="lazy" decoding="async"/><span>{item.name}</span>
          </button>)}
        </div>}
      </div>
    </section>
  );
}
