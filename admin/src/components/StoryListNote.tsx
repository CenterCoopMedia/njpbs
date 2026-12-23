import { useContext, useEffect, useState } from "react";
import { Link } from "react-router";
import type { StoryListSummary } from "../lib/functions";
import { storyListsPath } from "../lib/routes";
import { ContentShelfSources } from "./ContentShelfPicker";

/** The list that holds a saved Post. A failed read shows nothing: this is a hint and must not disturb the editor. */
export function useStoryListOf(postId: string | undefined): StoryListSummary | null {
  const { loadStoryList } = useContext(ContentShelfSources);
  const [found, setFound] = useState<{ postId: string; list: StoryListSummary | null } | null>(null);
  useEffect(() => {
    if (!postId || !loadStoryList) return;
    let current = true;
    loadStoryList(postId).then(
      (list) => current && setFound({ postId, list }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [loadStoryList, postId]);
  return found && found.postId === postId ? found.list : null;
}

export function StoryListNote({ list }: { list: StoryListSummary }) {
  return (
    <p>
      This story is in the list <Link to={storyListsPath(list.id)}>{list.name}</Link>.{" "}
      {list.published
        ? "Readers see the list on this story when two or more of its stories are live."
        : "The list is not published, so readers do not see it."}
    </p>
  );
}
