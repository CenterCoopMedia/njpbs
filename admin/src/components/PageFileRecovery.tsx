import { Component, lazy, type ReactNode } from "react";
import { loadPageFile, PageFileLoadError, pageReload, reloadOncePerBuild } from "../lib/page-file-load";
import { Button, InlineMessage } from "./ui/Primitives";

// React.lazy through the shared loader, so a missing file reaches a boundary as PageFileLoadError.
export const lazyPage: typeof lazy = (load) => lazy(() => loadPageFile(load));

export function PageFileMessage({
  error,
  reload = () => pageReload.now(),
  reloadHeld,
}: {
  error: PageFileLoadError;
  reload?: () => void;
  // Why the page must not reload yet; disables the button.
  reloadHeld?: string;
}) {
  return (
    <InlineMessage
      tone="error"
      title={error.missingAfterRelease ? "Boardwalk was updated" : "This part of Boardwalk could not load"}
    >
      <p>{error.missingAfterRelease ? error.message : "Check your connection, then reload the page."}</p>
      {reloadHeld ? <p>{reloadHeld}</p> : null}
      <Button disabled={Boolean(reloadHeld)} onClick={reload}>
        Reload page
      </Button>
    </InlineMessage>
  );
}

// Catches a failed page file load below it and leaves the rest of the screen running. With
// automaticReload, a file removed by a release reloads the page once per build; the caller turns
// it off while reloading would lose work. The decision is made when the load fails, so finishing
// that work later does not reload under the person.
export class PageFileBoundary extends Component<
  {
    children: ReactNode;
    automaticReload: boolean;
    reload?: () => void;
    fallback: (error: PageFileLoadError) => ReactNode;
  },
  { caught: boolean; error: unknown }
> {
  state = { caught: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { caught: true, error };
  }

  componentDidCatch(error: unknown) {
    if (this.props.automaticReload) reloadOncePerBuild(error, this.props.reload);
  }

  render() {
    if (!this.state.caught) return this.props.children;
    // Anything else belongs to the next boundary up.
    if (!(this.state.error instanceof PageFileLoadError)) throw this.state.error;
    return this.props.fallback(this.state.error);
  }
}
