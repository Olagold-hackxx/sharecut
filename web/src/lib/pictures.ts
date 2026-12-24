/// <reference types="vite/client" />
import market from "../img/market.webp";
import marketSmall from "../img/market-small.webp";
import marketLoop from "../img/market-loop.webp";
import marketLoopSmall from "../img/market-loop-small.webp";
import charger from "../img/charger.webp";
import coin from "../img/coin.webp";
import hongbao from "../img/hongbao.webp";
import jollof from "../img/jollof.webp";
import lantern from "../img/lantern.webp";
import megaphone from "../img/megaphone.webp";
import phone from "../img/phone.webp";
import receipt from "../img/receipt.webp";
import stand from "../img/stand.webp";
import tote from "../img/tote.webp";
import zobo from "../img/zobo.webp";
import { t } from "./lang";
import { h } from "./ui";

// Our own 3D renders. web/art/render.py makes them.
export const PICTURES = { charger, coin, hongbao, jollof, lantern, megaphone, phone, receipt, stand, tote, zobo };
export type Thing = keyof typeof PICTURES;

export const thing = (name: Thing, props: Record<string, unknown> = {}) => h("img", { src: PICTURES[name], alt: "", width: 320, height: 320, ...props });

/** The market. A still shows first; the moving one takes over once the page has loaded, if the visitor wants motion and isn't saving data. */
export function marketPicture(): HTMLElement {
  const img = h("img", { class: "market", src: marketSmall, srcset: `${marketSmall} 720w, ${market} 1240w`, sizes: "(min-width: 760px) 1200px, 150vw", width: 1240, height: 755, fetchpriority: "high",
    alt: t("A small clay market. Naira coins roll from the shop, through a moon gate, into a red envelope") });
  const saving = (navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData;
  if (!saving && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const swap = async () => {
      const moving = Object.assign(new Image(), { src: innerWidth < 760 ? marketLoopSmall : marketLoop });
      await moving.decode();
      img.removeAttribute("srcset");
      img.src = moving.src;
    };
    const start = () => void swap().catch(() => {}); // the still simply stays
    if (document.readyState === "complete") start();
    else addEventListener("load", start, { once: true });
  }
  return img;
}
