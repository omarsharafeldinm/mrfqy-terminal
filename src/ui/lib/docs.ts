import DOCS_PAGES from "./docs-pages.json";

/** Mrfqy Terminal: help links open the Mrfqy guide, one section per page key. */
export const DOCS_URL = "https://mrfqy.com/terminal/guide";

/**
 * Every core docs page the app links to. The docs site checks each one
 * exists, so add new links here rather than writing URLs inline.
 */
export type DocsPage = keyof typeof DOCS_PAGES;

/** Full URL of a core docs page. */
export function docsUrl(page: DocsPage = "home"): string {
  return page === "home" || !DOCS_PAGES[page] ? DOCS_URL : `${DOCS_URL}#${page}`;
}

export { DOCS_PAGES };
