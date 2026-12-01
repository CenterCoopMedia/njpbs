type SignupWindow = Window & typeof globalThis & { njpbsShowSignupForm?: () => void };

// Wisepops can take several seconds to answer on slow connections.
export const SIGNUP_LOAD_TIMEOUT_MS = 15_000;
// The Wisepops loader runs once per page, so Try again reloads the page and
// reopens the form there. History state carries that request across the
// reload. A link cannot set it, and it needs no storage.
const RETRY_STATE = "njpbsSignupRetry";

export function initNewsletterSignupEmbed(document: Document): void {
  const windowRef: SignupWindow | null = document.defaultView;
  const section = document.querySelector(".newsletter-signup-embed");
  const prompt = section?.querySelector<HTMLElement>("[data-signup-prompt]");
  const status = section?.querySelector<HTMLElement>("[data-signup-status]");
  const button = prompt?.querySelector<HTMLButtonElement>("[data-signup-show]");
  const target = section?.querySelector<HTMLElement>("[data-signup-target]");
  if (!windowRef || !section || !prompt || !status || !button || !target) return;

  let failureTimer: number | undefined;
  let rendered = false;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "btn btn--secondary";
  retry.textContent = "Try again";
  retry.hidden = true;
  retry.setAttribute("data-signup-retry", "");
  status.after(retry);

  const waitForForm = (focus: boolean): void => {
    if (failureTimer !== undefined) windowRef.clearTimeout(failureTimer);
    status.textContent = "Loading the sign-up form…";
    retry.hidden = true;
    if (focus) status.focus();
    prompt.hidden = true;
    failureTimer = windowRef.setTimeout(() => {
      status.textContent = "The sign-up form could not load.";
      retry.hidden = false;
    }, SIGNUP_LOAD_TIMEOUT_MS);
  };

  const showForm = (focus: boolean): void => {
    if (!windowRef.njpbsShowSignupForm) {
      status.textContent = "The sign-up form is unavailable on this page.";
      status.focus();
      prompt.hidden = true;
      return;
    }
    waitForForm(focus);
    windowRef.njpbsShowSignupForm();
  };

  button.addEventListener("click", () => showForm(true));
  retry.addEventListener("click", () => {
    windowRef.history.replaceState({ ...windowRef.history.state, [RETRY_STATE]: true }, "");
    windowRef.location.reload();
  });

  const { [RETRY_STATE]: retried, ...state } = windowRef.history.state ?? {};
  if (retried === true) {
    windowRef.history.replaceState(state, "");
    showForm(true);
  } else if (document.querySelector("script[data-njpbs-wisepops]")) waitForForm(false);

  if (!windowRef.ResizeObserver) return;
  new windowRef.ResizeObserver(([entry]) => {
    const visible = (entry?.contentRect.height ?? 0) > 0;
    if (visible === rendered) return;
    rendered = visible;
    if (failureTimer !== undefined) windowRef.clearTimeout(failureTimer);
    if (visible && [button, status, retry].includes(document.activeElement as HTMLButtonElement)) target.focus();
    prompt.hidden = visible;
    retry.hidden = true;
    status.textContent = "";
  }).observe(target);
}
