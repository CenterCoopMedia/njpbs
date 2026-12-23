import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNoticeLift } from "../../lib/notice-clearance";
import { Button } from "./Primitives";

export const SUCCESS_NOTICE_TIMEOUT_MS = 6_000;

interface SuccessNoticeAction {
  label: string;
  /**
   * Receives the controller of the route showing the notice. A notice kept across a route change
   * reports its result through it; the controller that showed the notice refuses late reports.
   */
  onClick: (current: SuccessNoticeController) => void;
}

interface SuccessNotice {
  id: number;
  message: string;
  tone: "success" | "error";
  action?: SuccessNoticeAction;
  secondaryAction?: SuccessNoticeAction;
  onDismiss?: () => void;
}

export interface SuccessNoticeOptions {
  preserveOnNextRoute?: boolean;
  tone?: "error";
  action?: SuccessNoticeAction;
  /** A second step after the action, such as "Open recycle bin" after Undo. Needs an action. */
  secondaryAction?: SuccessNoticeAction;
  /** Staff pressed Dismiss (not a timeout or a newer notice), such as to clear a saved record. */
  onDismiss?: () => void;
}

export interface SuccessNoticeController {
  available: boolean;
  isCurrent: () => boolean;
  /** Shows a notice and returns its id, or undefined when the route has gone away. */
  show: (message: string, options?: SuccessNoticeOptions) => number | undefined;
  /** True while the notice with this id is the one shown: not dismissed, timed out or replaced. */
  isShowing: (id: number) => boolean;
}

const unavailableController: SuccessNoticeController = {
  available: false,
  isCurrent: () => false,
  show: () => undefined,
  isShowing: () => false,
};

const SuccessNoticeContext = createContext<SuccessNoticeController>(unavailableController);

export function useSuccessNotice(): SuccessNoticeController {
  return useContext(SuccessNoticeContext);
}

export function SuccessNoticeProvider({ children, routeKey }: { children: ReactNode; routeKey: string }) {
  const messageId = useId();
  const region = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const activeId = useRef<number | null>(null);
  const latestId = useRef<number | null>(null);
  const remainingMs = useRef(SUCCESS_NOTICE_TIMEOUT_MS);
  const currentRouteKey = useRef(routeKey);
  const previousRouteKey = useRef(routeKey);
  const preserveFromRouteKey = useRef<string | null>(null);
  const announcementTimer = useRef<number | null>(null);
  const [notice, setNotice] = useState<SuccessNotice | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  currentRouteKey.current = routeKey;
  // React may render a route change in a transition and handle a click on the old route before
  // that render commits. A route is current while it is rendered or still on screen.
  const committedRouteKey = useRef(routeKey);
  useLayoutEffect(() => {
    committedRouteKey.current = routeKey;
  }, [routeKey]);

  const clearAnnouncementTimer = useCallback(() => {
    if (announcementTimer.current !== null) {
      window.clearTimeout(announcementTimer.current);
      announcementTimer.current = null;
    }
  }, []);
  const clearNotice = useCallback(() => {
    clearAnnouncementTimer();
    activeId.current = null;
    latestId.current = null;
    remainingMs.current = SUCCESS_NOTICE_TIMEOUT_MS;
    preserveFromRouteKey.current = null;
    setAnnouncement("");
    setNotice(null);
    setHovered(false);
    setFocused(false);
  }, [clearAnnouncementTimer]);

  const show = useCallback(
    (message: string, options?: SuccessNoticeOptions) => {
      // A caller keeps the controller from the route where its request began. Refuse a late
      // completion after that route has gone away, so old work cannot report success on the
      // screen that replaced it.
      if (currentRouteKey.current !== routeKey && committedRouteKey.current !== routeKey) return undefined;
      const trimmed = message.trim();
      if (!trimmed) return undefined;
      // A notice shown on a new route before the route-change effect runs belongs to that route:
      // mark the change handled so the effect does not clear it.
      if (previousRouteKey.current !== routeKey) previousRouteKey.current = routeKey;
      nextId.current += 1;
      const id = nextId.current;
      latestId.current = id;
      const tone = options?.tone ?? "success";
      preserveFromRouteKey.current = tone === "success" && options?.preserveOnNextRoute ? routeKey : null;
      clearAnnouncementTimer();
      // Clear and restore the live text so the same message is announced on repeated saves.
      setAnnouncement("");
      setNotice({
        id,
        message: trimmed,
        tone,
        action: options?.action,
        secondaryAction: options?.action ? options.secondaryAction : undefined,
        onDismiss: options?.onDismiss,
      });
      announcementTimer.current = window.setTimeout(() => {
        announcementTimer.current = null;
        if (latestId.current === id) setAnnouncement(trimmed);
      }, 0);
      return id;
    },
    [clearAnnouncementTimer, routeKey],
  );

  useEffect(() => {
    const previous = previousRouteKey.current;
    if (previous === routeKey) return;
    previousRouteKey.current = routeKey;
    if (preserveFromRouteKey.current === previous) {
      preserveFromRouteKey.current = null;
      return;
    }
    clearNotice();
  }, [clearNotice, routeKey]);

  useEffect(
    () => () => {
      clearAnnouncementTimer();
    },
    [clearAnnouncementTimer],
  );

  useEffect(() => {
    if (!notice) return;
    if (activeId.current !== notice.id) {
      activeId.current = notice.id;
      remainingMs.current = SUCCESS_NOTICE_TIMEOUT_MS;
    }
    if (notice.tone === "error") return;
    if (hovered || focused) return;

    const startedAt = Date.now();
    const duration = remainingMs.current;
    const timer = window.setTimeout(() => {
      if (latestId.current === notice.id) clearNotice();
    }, duration);
    return () => {
      window.clearTimeout(timer);
      if (activeId.current === notice.id) {
        remainingMs.current = Math.max(0, duration - (Date.now() - startedAt));
      }
    };
  }, [clearNotice, focused, hovered, notice]);

  useNoticeLift(region, notice !== null);

  const dismiss = () => {
    notice?.onDismiss?.();
    clearNotice();
  };

  const controller = useMemo<SuccessNoticeController>(
    () => ({
      available: true,
      isCurrent: () => currentRouteKey.current === routeKey || committedRouteKey.current === routeKey,
      show,
      isShowing: (id: number) => latestId.current === id,
    }),
    [routeKey, show],
  );

  return (
    <SuccessNoticeContext.Provider value={controller}>
      {children}
      <div aria-label="Notifications" className="success-notice-region" ref={region} role="region">
        {/* Keep one live node mounted, but clear and restore its text for each event. */}
        <span
          aria-atomic="true"
          aria-live={notice?.tone === "error" ? "assertive" : "polite"}
          className="success-notice-announcer sr-only"
        >
          {announcement}
        </span>
        {notice ? (
          <div
            className="success-notice"
            data-tone={notice.tone}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) {
                setFocused(false);
              }
            }}
            onFocus={() => setFocused(true)}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            <span aria-hidden={notice.action ? undefined : true} id={notice.action ? messageId : undefined}>
              {notice.message}
            </span>
            {notice.action ? (
              <div className="toolbar">
                <Button aria-describedby={messageId} onClick={() => notice.action?.onClick(controller)} type="button">
                  {notice.action.label}
                </Button>
                {notice.secondaryAction ? (
                  <Button
                    aria-describedby={messageId}
                    onClick={() => notice.secondaryAction?.onClick(controller)}
                    type="button"
                  >
                    {notice.secondaryAction.label}
                  </Button>
                ) : null}
                <Button onClick={dismiss} type="button" variant="ghost">
                  Dismiss
                </Button>
              </div>
            ) : (
              <Button onClick={dismiss} type="button" variant="ghost">
                Dismiss
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </SuccessNoticeContext.Provider>
  );
}
