import { useEffect, useRef, type ReactNode } from "react";
import { publicSiteUrl } from "../lib/dev-origins";
import { AUTHOR_PROFILE_RELEASE_COPY } from "../lib/author-profile-release";
import { Icon } from "./ui/Icon";
import { AsyncActionButton, Panel } from "./ui/Primitives";

// The first thing in My space: whether the author page is on, where it is, and who can change that.
//
// Turning a page on or off acts on the saved profile and then replaces the form with the answer, so the
// button waits while the form has unsaved changes. The reason takes the place of the line about who can
// change the page. Both lines hold the same cell, so the page does not move when a person starts to type.

export function AuthorPageStatus({
  canTurnOn,
  dirty,
  notice,
  onChange,
  pending,
  publicPath,
  published,
  children,
}: {
  canTurnOn: boolean;
  dirty: boolean;
  /** What the last change did, for screen readers. The heading shows it to everybody else. */
  notice: string | null;
  onChange: (visibility: "published" | "private") => void;
  pending: boolean;
  publicPath: string | null;
  published: boolean;
  /** Questions, conflicts and errors from a change. */
  children?: ReactNode;
}) {
  const copy = AUTHOR_PROFILE_RELEASE_COPY.selfPage({ canTurnOn, published });
  const address = published && publicPath ? publicSiteUrl(publicPath) : null;
  const canChange = published || canTurnOn;
  const waits = canChange && dirty;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const couldChange = useRef(canChange);
  // A Contributor who turns the page off loses the button, so the keyboard goes to the new state.
  useEffect(() => {
    if (couldChange.current && !canChange && document.activeElement === document.body) headingRef.current?.focus();
    couldChange.current = canChange;
  }, [canChange]);
  return (
    <Panel aria-labelledby="author-page-status-heading" className="author-page-status">
      <div className="author-page-status__row">
        <div className="author-page-status__text">
          <h2 id="author-page-status-heading" ref={headingRef} tabIndex={-1}>
            <Icon name={published ? "eye" : "eye-off"} />
            Your author page is {published ? "on" : "off"}
          </h2>
          {address ? (
            <a className="author-page-status__address" href={address} rel="noreferrer" target="_blank">
              <span>{address.replace(/^https?:\/\//, "")}</span> <Icon name="external-link" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : null}
          <p>{copy.effect}</p>
          <div className="author-page-status__lines">
            <p aria-hidden={waits} data-shown={!waits}>
              {copy.who}
            </p>
            {canChange ? (
              <p aria-hidden={!waits} data-shown={waits} id="author-page-status-wait">
                Save your changes first. Then you can turn the page {published ? "off" : "on"}.
              </p>
            ) : null}
          </div>
        </div>
        {canChange ? (
          <AsyncActionButton
            aria-describedby={waits ? "author-page-status-wait" : undefined}
            disabled={waits}
            label={published ? "Turn off my page" : "Turn on my page"}
            onClick={() => onChange(published ? "private" : "published")}
            pending={pending}
            pendingAnnouncement={published ? "Turning off your author page." : "Turning on your author page."}
            pendingLabel={published ? "Turning off…" : "Turning on…"}
            variant={published ? "secondary" : "primary"}
          />
        ) : null}
      </div>
      <p className="sr-only" role="status">
        {notice}
      </p>
      {children}
    </Panel>
  );
}
