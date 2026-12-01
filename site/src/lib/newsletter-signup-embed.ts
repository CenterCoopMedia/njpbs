type SignupWindow = Window & typeof globalThis & { njpbsShowSignupForm?: () => void };

// Wisepops can take several seconds to answer on slow connections.
export const SIGNUP_LOAD_TIMEOUT_MS = 15_000;
// The Wisepops loader runs once per page, so Try again reloads the page and
// reopens the form there. This session flag carries that request.
const RETRY_KEY = "njpbs-signup-retry";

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
    try {
      windowRef.sessionStorage.setItem(RETRY_KEY, "1");
    } catch {
      // Without session storage the reload still loads the form when tools are allowed.
    }
    windowRef.location.reload();
  });

  let retried = false;
  try {
    retried = windowRef.sessionStorage.getItem(RETRY_KEY) === "1";
    windowRef.sessionStorage.removeItem(RETRY_KEY);
  } catch {
    retried = false;
  }
  if (retried) showForm(true);
  else if (document.querySelector("script[data-njpbs-wisepops]")) waitForForm(false);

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
