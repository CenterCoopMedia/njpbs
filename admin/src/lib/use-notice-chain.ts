/**
 * Follow-up notices for a notice that outlives one route change.
 *
 * A delete from details or the viewer closes it, which changes the URL, so its "Moved to the
 * recycle bin" notice uses preserveOnNextRoute. The router can commit that URL change after the
 * user has pressed Undo (React Router applies it in a transition), so the follow-ups ("Restoring",
 * "Restored", a conflict) may start on the old route and finish on the new one. A chain accepts
 * the route the notice was shown on and, when it was preserved, the one route it lands on; any
 * later route change ends it, as it would for any other notice. The provider never keeps an error
 * through a route change, so an error shown while the change is pending is shown again on landing.
 */
import { useCallback, useLayoutEffect, useRef } from "react";
import type { SuccessNoticeController, SuccessNoticeOptions } from "../components/ui/SuccessNoticeRegion";

interface ChainState {
  offered: SuccessNoticeController;
  landed: SuccessNoticeController | null;
  /**
   * An error shown before the route change. The provider clears errors on a route change, so it
   * is shown again on landing, but only if it is still the notice shown: not dismissed or replaced.
   */
  carried: { id: number; message: string; options: SuccessNoticeOptions } | null;
}

export interface NoticeChain {
  /** Shows a follow-up if the chain's route is still current. Returns false when it was refused. */
  show: (message: string, options?: Omit<SuccessNoticeOptions, "preserveOnNextRoute">) => boolean;
  /** True while the chain's route is current. */
  isCurrent: () => boolean;
}

export function useNoticeChain(notice: SuccessNoticeController) {
  const latest = useRef(notice);
  const waiting = useRef(new Set<ChainState>());
  // Each route change gives a new controller, so the first committed controller after the offer
  // is the route a preserved notice landed on. Read it at commit: a route change renders in a
  // transition, and React may discard that render and build another controller.
  useLayoutEffect(() => {
    latest.current = notice;
    for (const chain of waiting.current) {
      if (notice !== chain.offered) {
        chain.landed = notice;
        waiting.current.delete(chain);
        if (chain.carried && chain.offered.isShowing(chain.carried.id))
          notice.show(chain.carried.message, chain.carried.options);
        chain.carried = null;
      }
    }
  }, [notice]);

  return useCallback((message: string, options: SuccessNoticeOptions = {}): NoticeChain => {
    const preserve = Boolean(options.preserveOnNextRoute);
    const state: ChainState = { offered: latest.current, landed: null, carried: null };
    state.offered.show(message, options);
    if (preserve) waiting.current.add(state);
    const current = () => {
      const controller = latest.current;
      if (controller === state.offered) return controller.isCurrent() ? controller : null;
      return preserve && controller === state.landed && controller.isCurrent() ? controller : null;
    };
    return {
      isCurrent: () => current() !== null,
      show: (next, nextOptions) => {
        const controller = current();
        if (!controller) return false;
        // Still waiting for the route change the first notice was kept for: keep this one too.
        const pending = preserve && state.landed === null && controller === state.offered;
        const id = controller.show(next, { ...nextOptions, preserveOnNextRoute: pending });
        state.carried =
          pending && id !== undefined && nextOptions?.tone === "error"
            ? { id, message: next, options: nextOptions }
            : null;
        return true;
      },
    };
  }, []);
}
