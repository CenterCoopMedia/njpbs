import type { SuccessNoticeOptions } from "../components/ui/SuccessNoticeRegion";

/**
 * A refused save explains itself in a notice inside the editor, which can be far below the text a
 * person is writing, in a collapsed section or in the closed details pane. The corner message leads
 * there, and stays until it is answered.
 */
export function conflictNoticeOptions(openDetails?: () => void): SuccessNoticeOptions {
  return {
    tone: "error",
    action: {
      label: "Show my choices",
      onClick: () => {
        const notice = document.querySelector<HTMLElement>("[data-save-conflict]");
        if (!notice) return;
        if (notice.closest('[data-zone="side"]')) openDetails?.();
        const collapsed = notice.closest(".editor-bento-card-body[hidden]");
        if (collapsed) document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(collapsed.id)}"]`)?.click();
        requestAnimationFrame(() => {
          notice.scrollIntoView({ block: "center" });
          // Focus the notice, not its first button: that button discards the draft.
          notice.focus({ preventScroll: true });
        });
      },
    },
  };
}
