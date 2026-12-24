import { UserFacingError } from "../errors.js";

/** Award listings Awwwards exposes as /websites/{slug}/ (seen in its filter menu). */
export const AWARDS = {
  sotd: { slug: "sites_of_the_day", label: "Site Of The Day" },
  sotm: { slug: "sites_of_the_month", label: "Site Of The Month" },
  soty: { slug: "sites_of_the_year", label: "Site Of The Year" },
  developer: { slug: "developer", label: "Developer Award" },
  honorable: { slug: "honorable", label: "Honorable Mention" },
  nominee: { slug: "nominees", label: "Nominee" },
} as const;
export type AwardKey = keyof typeof AWARDS;
export const AWARD_KEYS = Object.keys(AWARDS) as AwardKey[];

/** The fixed colour swatches in Awwwards' colour filter (taken from its filter menu, Dec 2026). */
export const AWWWARDS_COLORS = [
  "B42625", "DA4F48", "E88D88", "C14E0B", "F57327", "F0CED1", "FABC0F", "FAD15F", "FBE9A7",
  "819526", "B3CF3C", "CDDE7E", "1981C8", "49ABE8", "8FCAF0", "7B19C8", "9743D9", "BE83ED",
  "9D33A1", "C559C4", "DC94DE", "404040", "7A7A7A", "C4C4C4", "E4E3E3", "F3F2F2", "FFFFFF",
];

const NAMED_COLORS: Record<string, string> = {
  red: "B42625", orange: "F57327", yellow: "FABC0F", green: "819526", lime: "B3CF3C",
  blue: "1981C8", lightblue: "8FCAF0", purple: "7B19C8", violet: "9743D9", pink: "DC94DE",
  magenta: "C559C4", black: "404040", dark: "404040", gray: "7A7A7A", grey: "7A7A7A",
  white: "FFFFFF", beige: "FBE9A7", cream: "FBE9A7",
};

/** Same slug rule Awwwards uses in its links: "Web & Interactive" -> "web-interactive", "Three.js" -> "three-js". */
export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Maps any hex or colour name to the nearest Awwwards swatch. */
export function nearestAwwwardsColor(input: string): string {
  const raw = input.trim().toLowerCase().replace(/^#/, "");
  if (NAMED_COLORS[raw]) return NAMED_COLORS[raw]!;
  let hex = raw;
  if (/^[0-9a-f]{3}$/.test(hex)) hex = hex.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/.test(hex)) {
    throw new UserFacingError(
      `Unknown colour "${input}". Use a hex like #1981C8 or one of: ${Object.keys(NAMED_COLORS).join(", ")}.`,
    );
  }
  const [r, g, b] = hexToRgb(hex);
  let best = AWWWARDS_COLORS[0]!;
  let bestD = Infinity;
  for (const c of AWWWARDS_COLORS) {
    const [r2, g2, b2] = hexToRgb(c);
    const d = 2 * (r - r2) ** 2 + 4 * (g - g2) ** 2 + 3 * (b - b2) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

export interface SearchFilters {
  category?: string;
  tag?: string;
  technology?: string;
  color?: string;
  award?: AwardKey;
}

export interface ListingPlan {
  /** The one Awwwards path we fetch (it only supports one filter per URL). */
  path: string;
  /** Which filter the path applies. */
  pathFilter: string;
  /** Filters applied afterwards to the cards on that page. */
  clientFilters: { kind: "category" | "tag" | "technology" | "award"; value: string }[];
  /** Normalised colour, when one was asked for. */
  color?: string;
  /** Filters that could not be applied, with the reason. */
  ignored?: string[];
}

/**
 * Awwwards listing URLs take one filter segment (/websites/{filter}/). robots.txt
 * disallows /websites/? so there is no pagination or query-string filtering.
 * Priority for the path: award > color > technology > category > tag.
 * Remaining filters are matched against each card's tags and badges.
 */
export function planListing(f: SearchFilters): ListingPlan {
  const client: ListingPlan["clientFilters"] = [];
  let color: string | undefined;
  if (f.color) color = nearestAwwwardsColor(f.color);

  const candidates: { kind: "award" | "color" | "technology" | "category" | "tag"; segment: string; value: string }[] = [];
  if (f.award) candidates.push({ kind: "award", segment: AWARDS[f.award].slug, value: f.award });
  if (color) candidates.push({ kind: "color", segment: `%23${color}`, value: `#${color}` });
  for (const kind of ["technology", "category", "tag"] as const) {
    const v = f[kind];
    if (v && v.trim()) {
      const s = slugify(v);
      if (!s) throw new UserFacingError(`Filter ${kind}="${v}" is empty after normalising.`);
      candidates.push({ kind, segment: s, value: v.trim() });
    }
  }
  if (candidates.length === 0) {
    return { path: "/websites/", pathFilter: "none (latest honoured sites)", clientFilters: [], color };
  }
  const [first, ...rest] = candidates;
  const ignored: string[] = [];
  for (const c of rest) {
    if (c.kind === "color") {
      // Colour is only knowable from the listing URL, which already holds the award filter.
      ignored.push(`color=${c.value} (Awwwards can only filter colour through the URL, which is already used by ${first!.kind})`);
      continue;
    }
    client.push({ kind: c.kind, value: c.value });
  }
  return {
    path: `/websites/${first!.segment}/`,
    pathFilter: `${first!.kind}=${first!.value}`,
    clientFilters: client,
    color,
    ...(ignored.length ? { ignored } : {}),
  };
}
