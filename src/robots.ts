/**
 * Minimal robots.txt evaluator (RFC 9309 semantics): picks the most specific
 * user-agent group, then the longest matching rule; on a tie Allow wins.
 * Supports `*` wildcards and a trailing `$` anchor.
 */
interface Rule {
  allow: boolean;
  pattern: string;
  re: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

function compile(pattern: string): RegExp {
  let p = pattern;
  const anchored = p.endsWith("$");
  if (anchored) p = p.slice(0, -1);
  const body = p
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp("^" + body + (anchored ? "$" : ""));
}

export class Robots {
  private readonly groups: Group[] = [];

  constructor(txt: string) {
    let current: Group | undefined;
    let lastWasAgent = false;
    for (const rawLine of txt.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, "").trim();
      const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = m[1]!.toLowerCase();
      const value = m[2]!.trim();
      if (key === "user-agent") {
        if (!current || !lastWasAgent) {
          current = { agents: [], rules: [] };
          this.groups.push(current);
        }
        current.agents.push(value.toLowerCase());
        lastWasAgent = true;
        continue;
      }
      lastWasAgent = false;
      if (!current) continue;
      if (key === "allow" || key === "disallow") {
        if (value === "") continue; // empty Disallow means allow all
        current.rules.push({ allow: key === "allow", pattern: value, re: compile(value) });
      }
    }
  }

  private groupFor(userAgentToken: string): Group[] {
    const token = userAgentToken.toLowerCase();
    const specific = this.groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
    if (specific.length) return specific;
    return this.groups.filter((g) => g.agents.includes("*"));
  }

  /** `pathWithQuery` must start with "/" and include the query string if any. */
  isAllowed(pathWithQuery: string, userAgentToken: string): boolean {
    const rules = this.groupFor(userAgentToken).flatMap((g) => g.rules);
    let best: Rule | undefined;
    for (const r of rules) {
      if (!r.re.test(pathWithQuery)) continue;
      if (
        !best ||
        r.pattern.length > best.pattern.length ||
        (r.pattern.length === best.pattern.length && r.allow && !best.allow)
      ) {
        best = r;
      }
    }
    return best ? best.allow : true;
  }
}
