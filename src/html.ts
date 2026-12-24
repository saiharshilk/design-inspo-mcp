/**
 * Tiny DOM helpers over parse5 (no CSS-selector engine needed for our simple queries).
 */
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";

export type Node = DefaultTreeAdapterMap["node"];
export type Element = DefaultTreeAdapterMap["element"];

export function parseHtml(html: string): Element {
  // parse5 returns a Document; wrap it as an element-like root for the helpers.
  const doc = parse(html);
  const root = doc.childNodes.find((n) => isElement(n));
  if (!root) throw new Error("empty document");
  return root as Element;
}

export function isElement(n: Node): n is Element {
  return (n as Element).tagName !== undefined;
}

export function attr(el: Element | undefined, name: string): string | undefined {
  return el?.attrs.find((a) => a.name === name)?.value;
}

export function classes(el: Element): string[] {
  return (attr(el, "class") ?? "").split(/\s+/).filter(Boolean);
}

export function hasClass(el: Element, cls: string): boolean {
  return classes(el).includes(cls);
}

function children(el: Element): Node[] {
  const tpl = el as Element & { content?: { childNodes: Node[] } };
  return tpl.content ? tpl.content.childNodes : el.childNodes;
}

/** Depth-first list of all descendant elements matching the predicate. */
export function findAll(root: Element, pred: (el: Element) => boolean): Element[] {
  const out: Element[] = [];
  const stack: Node[] = [...children(root)].reverse();
  while (stack.length) {
    const n = stack.pop()!;
    if (!isElement(n)) continue;
    if (pred(n)) out.push(n);
    const kids = children(n);
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
  return out;
}

export function findFirst(root: Element, pred: (el: Element) => boolean): Element | undefined {
  return findAll(root, pred)[0];
}

export const byClass = (cls: string) => (el: Element) => hasClass(el, cls);
export const byTag = (tag: string) => (el: Element) => el.tagName === tag;
export const byTagClass = (tag: string, cls: string) => (el: Element) =>
  el.tagName === tag && hasClass(el, cls);

/** Whitespace-collapsed text content. */
export function text(el: Element | undefined): string {
  if (!el) return "";
  const parts: string[] = [];
  const walk = (n: Node) => {
    if ((n as { nodeName: string }).nodeName === "#text") parts.push((n as { value: string }).value);
    else if (isElement(n)) {
      if (n.tagName === "script" || n.tagName === "style") return;
      children(n).forEach(walk);
    }
  };
  walk(el);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Text of the element's own text nodes only (skips nested elements). */
export function ownText(el: Element): string {
  return el.childNodes
    .filter((n) => n.nodeName === "#text")
    .map((n) => (n as { value: string }).value)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
