import { SiteClient, looksLikeChallenge, type SiteClientOptions } from "../siteClient.js";

export { looksLikeChallenge, MIN_INTERVAL_MS, type Fetcher, type FetchResult } from "../siteClient.js";

export const AWWWARDS_ORIGIN = "https://www.awwwards.com";

export class AwwwardsClient extends SiteClient {
  constructor(opts: SiteClientOptions = {}) {
    super({ origin: AWWWARDS_ORIGIN, label: "Awwwards", isChallenge: looksLikeChallenge }, opts);
  }
}
