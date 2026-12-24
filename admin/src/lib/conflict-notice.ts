import type { SuccessNoticeOptions } from "../components/ui/SuccessNoticeRegion";

/**
 * A refused save explains itself in a notice inside the editor, which can be far below the text a
 * person is writing. The corner message leads there, and stays until it is answered.
 */
export const CONFLICT_NOTICE_OPTIONS: SuccessNoticeOptions = {
  tone: "error",
  action: {
    label: "Show my choices",
    onClick: () => {
      const notice = document.querySelector<HTMLElement>("[data-save-conflict]");
      if (!notice) return;
      notice.scrollIntoView({ block: "center" });
      // Focus the notice, not its first button: that button discards the draft.
      notice.focus({ preventScroll: true });
    },
  },
};
