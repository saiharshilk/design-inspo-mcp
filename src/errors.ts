/** Errors with messages that are safe and useful to show to the calling model. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

/** A site refused us (403/429/challenge page). That site's client stops for the rest of the session. */
export class BlockedError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = "BlockedError";
  }
}

export class RobotsDisallowedError extends UserFacingError {
  constructor(path: string, host = "awwwards.com") {
    super(`robots.txt on ${host} disallows ${path}; not fetching it.`);
    this.name = "RobotsDisallowedError";
  }
}

export class ParseError extends UserFacingError {
  constructor(what: string, url: string) {
    super(
      `Could not parse ${what} from ${url}. The site may have changed its format. ` +
        `No results were invented; please report this at the project's GitHub issues.`,
    );
    this.name = "ParseError";
  }
}

export class BlockedUrlError extends UserFacingError {
  constructor(url: string, reason: string) {
    super(`Refusing to open ${url}: ${reason}. analyze_site only opens public http(s) URLs.`);
    this.name = "BlockedUrlError";
  }
}
