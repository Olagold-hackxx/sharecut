/// <reference types="vite/client" />
import stall from "../img/stall.webp";
import stallSmall from "../img/stall-small.webp";
import zobo from "../img/zobo.webp";
import jollof from "../img/jollof.webp";
import charger from "../img/charger.webp";
import tote from "../img/tote.webp";
import coin from "../img/coin.webp";
import wallet from "../img/wallet.webp";
import stand from "../img/stand.webp";
import { h } from "./ui";

// Our own 3D renders. web/art/render.py makes them.
const OBJECTS = { zobo, jollof, charger, tote, coin, wallet, stand };
export type Thing = keyof typeof OBJECTS;

export const thing = (name: Thing, props: Record<string, unknown> = {}) => h("img", { src: OBJECTS[name], alt: "", width: 320, height: 320, ...props });

export const stallPicture = () =>
  h("img", { src: stallSmall, srcset: `${stallSmall} 720w, ${stall} 1200w`, sizes: "(min-width: 860px) 620px, 100vw", alt: "A shopkeeper at a market stall with a QR code on the counter", width: 1200, height: 1400, fetchpriority: "high" });
