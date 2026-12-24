import { t } from "./lang";

type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

/** Builds an element. Strings always become text nodes, so nothing here can inject HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = v as string;
    else if (k === "value") (el as unknown as HTMLInputElement).value = v as string;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  el.append(...kids.filter((c): c is Node | string | number => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

export const app = document.getElementById("app")!;
export const show = (...nodes: Child[]) => app.replaceChildren(...nodes.filter((n): n is Node => n instanceof Node));

export function toast(message: string): void {
  document.querySelector(".toast")?.remove();
  const box = h("div", { class: "toast", role: "status" }, message);
  document.body.append(box);
  setTimeout(() => box.remove(), 3500);
}

/** Runs an action with the button disabled, and shows any error as a toast. */
export function busy(fn: () => Promise<unknown>) {
  return async (ev: Event) => {
    ev.preventDefault();
    const form = ev.currentTarget as HTMLElement;
    const btn = form instanceof HTMLFormElement ? form.querySelector<HTMLButtonElement>("button[type=submit]") : (form as HTMLButtonElement);
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    try {
      await fn();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
    }
  };
}

export async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("{what} copied", { what }));
  } catch {
    toast(t("Could not copy. Press and hold the text instead."));
  }
}

/** A shortened payment hash that copies in full when tapped. */
export function hash(value: string, label: string): HTMLElement {
  return h("button", { type: "button", class: "hash", title: value, "aria-label": t("Copy {what} {value}", { what: label, value }), onclick: () => copy(value, label) },
    `${value.slice(0, 8)}…${value.slice(-6)}`);
}

/** Calls `fn` now and then every `ms`, skipping ticks while the page is hidden unless `always`. */
export function every(ms: number, fn: () => Promise<unknown>, always = false): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    if (always || !document.hidden) await fn().catch(() => {});
    if (!stopped) timer = setTimeout(tick, ms);
  };
  void tick();
  return () => { stopped = true; clearTimeout(timer); };
}

export function lostPage(message: string): void {
  show(h("section", { class: "card center" }, h("h1", {}, t("That didn't load")), h("p", {}, message),
    h("button", { class: "cta", onclick: () => location.reload() }, t("Try again"))));
}
