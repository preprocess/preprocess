declare global {
  namespace Cloudflare {
    interface Env {
      // The API's public origin with /v1, which the reference documents.
      API_URL: string;
      // The production docs origin for canonicals, the sitemap and the
      // noindex header on every other host; unset on a self-hosted install
      // without a docs domain.
      DOCS_URL?: string;
      // Our status page, set only on our own stages (spec 16).
      STATUS_URL?: string;
    }
  }
}

export {};
