import { privatePreviewOrigin } from "./dev-origins";

export function previewPageUrl(origin: string, pagePath: string, queueId: string): string {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password || base.port || base.search || base.hash) {
    throw new Error("Invalid preview origin");
  }
  if (base.origin !== privatePreviewOrigin) throw new Error("Invalid preview host");
  if (!/^[A-Za-z0-9]{20}$/.test(queueId) || ![`/p/${queueId}/`, `/s/${queueId}/`].includes(base.pathname)) {
    throw new Error("Preview URL does not match this queue");
  }
  const url = new URL(pagePath.replace(/^\/+/, ""), base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error("Invalid preview page path");
  }
  return url.toString();
}
