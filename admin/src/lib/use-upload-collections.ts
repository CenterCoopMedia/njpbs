import { useEffect, useRef, useState } from "react";
import {
  MEDIA_COLLECTION_LIST_SCOPES as scopes,
  listMediaCollections,
  type MediaCollectionListScope,
  type MediaCollectionSummary,
} from "./media-collections";

type Page = { records: MediaCollectionSummary[]; nextCursor: string | null; error?: boolean };

export function useUploadCollections(userId: string, getIdToken: () => Promise<string>) {
  const [pages, setPages] = useState<Partial<Record<MediaCollectionListScope, Page>>>({});
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);

  async function load(current: number, previous: typeof pages) {
    setLoading(true);
    const token = Promise.resolve().then(getIdToken);
    const entries = await Promise.all(
      scopes.map(async (scope) => {
        const page = previous[scope];
        if (page && !page.error && !page.nextCursor) return [scope, page] as const;
        try {
          const idToken = await token;
          if (generation.current !== current) return [scope, page] as const;
          const result = await listMediaCollections(idToken, {
            scope,
            lifecycle: "active",
            limit: 30,
            cursor: page?.nextCursor ?? undefined,
          });
          return [
            scope,
            { records: [...(page?.records ?? []), ...result.collections], nextCursor: result.nextCursor },
          ] as const;
        } catch {
          return [scope, { records: page?.records ?? [], nextCursor: page?.nextCursor ?? null, error: true }] as const;
        }
      }),
    );
    if (generation.current !== current) return;
    setPages(Object.fromEntries(entries));
    setLoading(false);
  }

  useEffect(() => {
    setPages({});
    void load(++generation.current, {});
    return () => {
      generation.current++;
    };
  }, [userId, getIdToken]);

  return {
    collections: scopes.flatMap((scope) => pages[scope]?.records.filter((collection) => collection.canEdit) ?? []),
    loading,
    error: scopes.some((scope) => pages[scope]?.error),
    hasMore: scopes.some((scope) => pages[scope]?.nextCursor),
    loadMore: () => {
      if (!loading) void load(generation.current, pages);
    },
  };
}
