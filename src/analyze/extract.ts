/**
 * Runs INSIDE the page via page.evaluate. It must be self-contained: no imports,
 * no references to outer scope. It only measures computed styles; it never
 * returns large page text (page text is untrusted data).
 */
export interface ExtractResult {
  meta: { title: string; lang: string; docHeight: number; viewport: { w: number; h: number } };
  fonts: { family: string; share: number; weights: number[] }[];
  loadedFontFaces: string[];
  typeScale: { px: number; count: number; tags: string[]; weight: number; lineHeight: string; letterSpacing: string; transform: string }[];
  roles: Record<string, { px: number; weight: number; family: string; lineHeight: string; letterSpacing: string; transform: string } | undefined>;
  colors: {
    text: { hex: string; share: number }[];
    background: { hex: string; share: number }[];
    border: { hex: string; count: number }[];
    cssVariables: { name: string; value: string }[];
    pageBackground: string;
  };
  spacing: { values: { px: number; count: number }[]; baseUnitGuess: number | null };
  layout: {
    sections: number;
    maxContentWidths: { px: number; count: number }[];
    gridContainers: number;
    flexContainers: number;
    gridTemplates: string[];
    fixedOrSticky: number;
    heroHeightVh: number | null;
    radii: { value: string; count: number }[];
    shadows: number;
  };
  motion: {
    libraries: string[];
    frameworks: string[];
    elementsWithTransition: number;
    elementsWithAnimation: number;
    keyframes: number;
    canvases: number;
    /** Canvases covering at least 30% of the viewport (usually WebGL/2D scenes). */
    largeCanvases: number;
    videos: number;
    respectsReducedMotion: boolean | null;
    smoothScroll: boolean;
  };
}

export function extractDesign(): ExtractResult {
  const MAX_ELEMENTS = 4000;
  const all = Array.from(document.querySelectorAll<HTMLElement>("body *")).slice(0, MAX_ELEMENTS);

  const toHex = (c: string): string | null => {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(c);
    if (!m) return null;
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (a < 0.05) return null;
    const h = (n: string) => Math.round(Math.min(255, parseFloat(n))).toString(16).padStart(2, "0");
    return ("#" + h(m[1]!) + h(m[2]!) + h(m[3]!)).toUpperCase();
  };
  const inc = <K,>(map: Map<K, number>, k: K, by = 1) => map.set(k, (map.get(k) ?? 0) + by);
  const top = <K,>(map: Map<K, number>, n: number) => Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, n);
  // eslint-disable-next-line no-control-regex -- strip control characters from untrusted page strings
  const clean = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  const firstFamily = (ff: string) => ff.split(",")[0]!.replace(/["']/g, "").trim();

  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const isVisible = (el: HTMLElement, cs: CSSStyleDeclaration) => {
    if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const ownTextLength = (el: HTMLElement) => {
    let n = 0;
    el.childNodes.forEach((c) => {
      if (c.nodeType === 3) n += (c.textContent ?? "").trim().length;
    });
    return n;
  };

  const fontShare = new Map<string, number>();
  const fontWeights = new Map<string, Set<number>>();
  const sizeMap = new Map<number, { count: number; tags: Map<string, number>; weight: number; lh: string; ls: string; tt: string }>();
  const textColors = new Map<string, number>();
  const bgColors = new Map<string, number>();
  const borderColors = new Map<string, number>();
  const spacing = new Map<number, number>();
  const maxWidths = new Map<number, number>();
  const radii = new Map<string, number>();
  const gridTemplates = new Map<string, number>();
  let grid = 0, flex = 0, fixed = 0, shadows = 0, withTransition = 0, withAnimation = 0;
  let totalText = 0;

  for (const el of all) {
    const cs = getComputedStyle(el);
    if (!isVisible(el, cs)) continue;
    const r = el.getBoundingClientRect();
    const tlen = ownTextLength(el);
    if (tlen > 0) {
      totalText += tlen;
      const fam = firstFamily(cs.fontFamily);
      inc(fontShare, fam, tlen);
      if (!fontWeights.has(fam)) fontWeights.set(fam, new Set());
      fontWeights.get(fam)!.add(parseInt(cs.fontWeight, 10) || 400);
      const px = Math.round(parseFloat(cs.fontSize) * 10) / 10;
      const e = sizeMap.get(px) ?? { count: 0, tags: new Map(), weight: parseInt(cs.fontWeight, 10) || 400, lh: cs.lineHeight, ls: cs.letterSpacing, tt: cs.textTransform };
      e.count += 1;
      inc(e.tags, el.tagName.toLowerCase());
      sizeMap.set(px, e);
      const c = toHex(cs.color);
      if (c) inc(textColors, c, tlen);
    }
    const bg = toHex(cs.backgroundColor);
    if (bg) inc(bgColors, bg, Math.min(r.width * r.height, vw * vh * 3));
    if (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderBottomWidth) > 0) {
      const bc = toHex(cs.borderTopColor);
      if (bc) inc(borderColors, bc);
    }
    for (const p of ["paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "marginTop", "marginBottom", "rowGap", "columnGap"] as const) {
      const v = parseFloat(cs[p]);
      if (v > 0 && v < 400) inc(spacing, Math.round(v));
    }
    if (cs.display.includes("grid")) {
      grid++;
      if (cs.gridTemplateColumns && cs.gridTemplateColumns !== "none") {
        const cols = cs.gridTemplateColumns.split(" ").length;
        inc(gridTemplates, `${cols} columns`);
      }
    }
    if (cs.display.includes("flex")) flex++;
    if (cs.position === "fixed" || cs.position === "sticky") fixed++;
    if (cs.maxWidth && cs.maxWidth.endsWith("px")) {
      const mw = Math.round(parseFloat(cs.maxWidth));
      if (mw >= 320) inc(maxWidths, mw);
    }
    if (cs.borderTopLeftRadius && cs.borderTopLeftRadius !== "0px") inc(radii, cs.borderTopLeftRadius);
    if (cs.boxShadow && cs.boxShadow !== "none") shadows++;
    if (cs.transitionDuration && cs.transitionDuration.split(",").some((d) => parseFloat(d) > 0)) withTransition++;
    if (cs.animationName && cs.animationName !== "none") withAnimation++;
  }

  const roleOf = (selector: string) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((e) => {
      const cs = getComputedStyle(e);
      return isVisible(e, cs) && (e.textContent ?? "").trim().length > 0;
    });
    if (!el) return undefined;
    const cs = getComputedStyle(el);
    return {
      px: Math.round(parseFloat(cs.fontSize) * 10) / 10,
      weight: parseInt(cs.fontWeight, 10) || 400,
      family: firstFamily(cs.fontFamily),
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      transform: cs.textTransform,
    };
  };
  const roles: ExtractResult["roles"] = {
    h1: roleOf("h1"), h2: roleOf("h2"), h3: roleOf("h3"), body: roleOf("p"),
    link: roleOf("a"), button: roleOf("button, [role=button], .button, .btn"), nav: roleOf("nav a, header a"),
  };

  // CSS custom properties that hold colours, from same-origin stylesheets' :root rules.
  const cssVariables: { name: string; value: string }[] = [];
  let keyframes = 0;
  let reduced: boolean | null = null;
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // cross-origin
    }
    const walk = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSKeyframesRule) keyframes++;
        else if (rule instanceof CSSMediaRule) {
          if (/prefers-reduced-motion/.test(rule.conditionText)) reduced = true;
          walk(rule.cssRules);
        } else if (rule instanceof CSSStyleRule && /(^|,)\s*(:root|html)\s*($|,)/.test(rule.selectorText)) {
          for (let i = 0; i < rule.style.length && cssVariables.length < 40; i++) {
            const name = rule.style[i]!;
            if (!name.startsWith("--")) continue;
            const value = rule.style.getPropertyValue(name).trim();
            if (/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color\()/i.test(value)) {
              cssVariables.push({ name: clean(name, 60), value: clean(value, 60) });
            }
          }
        }
      }
    };
    walk(rules);
  }
  if (reduced === null && keyframes + withAnimation + withTransition > 0) reduced = false;

  // Libraries: globals and script URLs.
  const w = window as unknown as Record<string, unknown>;
  const scripts = Array.from(document.scripts).map((s) => s.src.toLowerCase()).filter(Boolean);
  const libChecks: [string, () => boolean][] = [
    ["GSAP", () => !!w.gsap || !!w.TweenMax || scripts.some((s) => /gsap|tweenmax/.test(s))],
    ["GSAP ScrollTrigger", () => !!w.ScrollTrigger || scripts.some((s) => /scrolltrigger/.test(s))],
    ["Lenis", () => !!w.Lenis || !!w.lenis || document.documentElement.classList.contains("lenis") || scripts.some((s) => /lenis/.test(s))],
    ["Locomotive Scroll", () => !!w.LocomotiveScroll || document.documentElement.classList.contains("has-scroll-smooth") || !!document.querySelector("[data-scroll-container]")],
    ["Three.js", () => !!w.THREE || !!w.__THREE__ || scripts.some((s) => /three(\.module)?(\.min)?\.js/.test(s))],
    ["Barba.js", () => !!w.barba || !!document.querySelector("[data-barba]")],
    ["Swup", () => !!w.swup || !!document.querySelector("#swup")],
    ["Swiper", () => !!w.Swiper || !!document.querySelector(".swiper, .swiper-container")],
    ["Splide", () => !!document.querySelector(".splide")],
    ["anime.js", () => !!w.anime || scripts.some((s) => /anime(\.min)?\.js/.test(s))],
    ["Lottie", () => !!w.lottie || !!w.bodymovin || !!document.querySelector("lottie-player, dotlottie-player")],
    ["Rive", () => !!w.rive || scripts.some((s) => /rive/.test(s))],
    ["Spline", () => !!document.querySelector("spline-viewer") || scripts.some((s) => /spline/.test(s))],
    ["PixiJS", () => !!w.PIXI],
    ["p5.js", () => !!w.p5],
    ["OGL", () => scripts.some((s) => /\bogl\b/.test(s))],
    ["Matter.js", () => !!w.Matter],
    ["SplitType / Splitting", () => !!w.SplitType || !!w.Splitting || !!document.querySelector("[data-splitting], .split-line, .char")],
    ["Motion (Framer Motion)", () => !!document.querySelector("[data-projection-id], [data-framer-appear-id]")],
    ["AOS", () => !!w.AOS || !!document.querySelector("[data-aos]")],
    ["Webflow Interactions", () => !!w.Webflow || !!document.documentElement.getAttribute("data-wf-page")],
  ];
  const fwChecks: [string, () => boolean][] = [
    ["Next.js", () => !!document.getElementById("__NEXT_DATA__") || !!w.next || scripts.some((s) => /\/_next\//.test(s))],
    ["Nuxt", () => !!w.__NUXT__ || !!w.$nuxt || scripts.some((s) => /\/_nuxt\//.test(s))],
    ["Astro", () => !!document.querySelector("astro-island")],
    ["SvelteKit", () => !!document.querySelector("[data-sveltekit-preload-data]") || scripts.some((s) => /_app\/immutable/.test(s))],
    ["React", () => !!document.querySelector("[data-reactroot]") || !!w.React || !!(document.getElementById("root") as unknown as Record<string, unknown> | null)?._reactRootContainer || Array.from(document.querySelectorAll("body *")).slice(0, 50).some((e) => Object.keys(e).some((k) => k.startsWith("__react")))],
    ["Vue", () => !!w.Vue || !!document.querySelector("[data-v-app]") || Array.from(document.querySelectorAll("body *")).slice(0, 200).some((e) => Array.from(e.attributes).some((a) => a.name.startsWith("data-v-")))],
    ["Framer", () => !!document.querySelector("[data-framer-hydrate-v2], #__framer-badge-container") || scripts.some((s) => /framerusercontent|framer\.com/.test(s))],
    ["Webflow", () => !!document.documentElement.getAttribute("data-wf-site")],
    ["WordPress", () => scripts.some((s) => /wp-content|wp-includes/.test(s))],
    ["Shopify", () => !!w.Shopify],
  ];
  const run = (checks: [string, () => boolean][]) =>
    checks.filter(([, f]) => {
      try {
        return f();
      } catch {
        return false;
      }
    }).map(([n]) => n);

  const canvases = Array.from(document.querySelectorAll("canvas"));
  const largeCanvases = canvases.filter((c) => {
    const r = c.getBoundingClientRect();
    return r.width * r.height >= vw * vh * 0.3;
  }).length;

  const sections = document.querySelectorAll("section, header, footer, main > div, article").length;
  const firstBlock = document.querySelector<HTMLElement>("main section, section, header, main > *");
  const heroH = firstBlock ? Math.round((firstBlock.getBoundingClientRect().height / vh) * 100) : null;

  const spacingTop = top(spacing, 14).map(([px, count]) => ({ px, count }));
  let base: number | null = null;
  const spacingVals = spacingTop.filter((s) => s.px >= 4).map((s) => s.px);
  for (const unit of [8, 4, 5, 6, 10]) {
    if (spacingVals.length >= 4 && spacingVals.filter((v) => v % unit === 0).length / spacingVals.length >= 0.7) {
      base = unit;
      break;
    }
  }

  const share = (map: Map<string, number>, total: number, n: number) =>
    top(map, n).map(([hex, v]) => ({ hex, share: Math.round((v / Math.max(total, 1)) * 1000) / 10 }));
  const textTotal = Array.from(textColors.values()).reduce((a, b) => a + b, 0);
  const bgTotal = Array.from(bgColors.values()).reduce((a, b) => a + b, 0);

  const pageBg = toHex(getComputedStyle(document.body).backgroundColor) ?? toHex(getComputedStyle(document.documentElement).backgroundColor) ?? "#FFFFFF (default)";
  const faces: string[] = [];
  try {
    document.fonts.forEach((f) => {
      if (f.status === "loaded" && faces.length < 30) faces.push(clean(`${f.family.replace(/["']/g, "")} ${f.weight} ${f.style}`, 80));
    });
  } catch {
    /* ignore */
  }

  return {
    meta: {
      title: clean(document.title, 120),
      lang: clean(document.documentElement.lang || "", 20),
      docHeight: Math.round(document.documentElement.scrollHeight),
      viewport: { w: vw, h: vh },
    },
    fonts: top(fontShare, 6).map(([family, v]) => ({
      family: clean(family, 60),
      share: Math.round((v / Math.max(totalText, 1)) * 1000) / 10,
      weights: Array.from(fontWeights.get(family) ?? []).sort((a, b) => a - b),
    })),
    loadedFontFaces: Array.from(new Set(faces)),
    typeScale: Array.from(sizeMap.entries())
      .sort((a, b) => b[0] - a[0])
      .filter(([, e]) => e.count >= 1)
      .slice(0, 14)
      .map(([px, e]) => ({
        px,
        count: e.count,
        tags: top(e.tags, 3).map(([t]) => t),
        weight: e.weight,
        lineHeight: e.lh,
        letterSpacing: e.ls,
        transform: e.tt,
      })),
    roles,
    colors: {
      text: share(textColors, textTotal, 8),
      background: share(bgColors, bgTotal, 8),
      border: top(borderColors, 5).map(([hex, count]) => ({ hex, count })),
      cssVariables,
      pageBackground: pageBg,
    },
    spacing: { values: spacingTop, baseUnitGuess: base },
    layout: {
      sections,
      maxContentWidths: top(maxWidths, 5).map(([px, count]) => ({ px, count })),
      gridContainers: grid,
      flexContainers: flex,
      gridTemplates: top(gridTemplates, 5).map(([t, n]) => `${t} ×${n}`),
      fixedOrSticky: fixed,
      heroHeightVh: heroH,
      radii: top(radii, 5).map(([value, count]) => ({ value, count })),
      shadows,
    },
    motion: {
      libraries: run(libChecks),
      frameworks: run(fwChecks),
      elementsWithTransition: withTransition,
      elementsWithAnimation: withAnimation,
      keyframes,
      canvases: canvases.length,
      largeCanvases,
      videos: document.querySelectorAll("video").length,
      respectsReducedMotion: reduced,
      smoothScroll:
        getComputedStyle(document.documentElement).scrollBehavior === "smooth" ||
        document.documentElement.classList.contains("lenis") ||
        !!document.querySelector("[data-scroll-container]"),
    },
  };
}
