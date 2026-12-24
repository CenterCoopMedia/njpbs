import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockScriptRequests } from "./mock-script-requests";
import {
  ANALYTICS_CONSENT_DENIED,
  ANALYTICS_CONSENT_GRANTED,
  initAnalyticsConsent,
  initUnderwritingImpressions,
  isGa4MeasurementId,
  readAnalyticsConsent,
  recordDonateClick,
  recordSiteSearch,
  recordUnderwritingClick,
} from "../src/lib/analytics-consent";
import { donateUrl } from "../src/data/launch-fallback";

type TestWindow = Window & {
  dataLayer?: IArguments[];
  gtag?: (...args: unknown[]) => void;
  njpbsLoadMailchimp?: () => void;
  njpbsLoadWisepops?: () => void;
  njpbsStopWisepops?: () => void;
  $mcSite?: {
    createCookie: ReturnType<typeof vi.fn>;
    enableOptIn: ReturnType<typeof vi.fn>;
  };
};

function banner(): HTMLElement {
  document.body.innerHTML = `
    <button data-consent-open>Open</button>
    <aside data-analytics-consent data-measurement-id="G-TEST123456" hidden>
      <p data-consent-choice>Choice</p>
      <p data-consent-gpc hidden>GPC</p>
      <div data-consent-choice>
        <button data-consent-deny>Deny</button>
        <button data-consent-grant>Grant</button>
      </div>
      <div data-consent-gpc hidden>
        <button data-consent-close hidden>Close</button>
      </div>
    </aside>`;
  return document.querySelector<HTMLElement>("[data-analytics-consent]")!;
}

function setGpc(enabled: boolean): void {
  Object.defineProperty(navigator, "globalPrivacyControl", {
    configurable: true,
    value: enabled,
  });
}

function clearCookies(): void {
  for (const name of ["njpbs-consent", "mc_user_optin", "_ga", "_ga_TEST"]) {
    document.cookie = `${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`;
  }
}

beforeEach(() => {
  mockScriptRequests();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  clearCookies();
  setGpc(false);
  delete (window as TestWindow).dataLayer;
  delete (window as TestWindow).gtag;
  delete (window as TestWindow).njpbsLoadMailchimp;
  delete (window as TestWindow).njpbsLoadWisepops;
  delete (window as TestWindow).njpbsStopWisepops;
  delete (window as TestWindow).$mcSite;
  delete (window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"];
});

describe("analytics consent", () => {
  it("accepts GA4 measurement IDs and rejects other tag shapes", () => {
    expect(isGa4MeasurementId("G-TEST123456")).toBe(true);
    expect(isGa4MeasurementId("UA-123-1")).toBe(false);
    expect(isGa4MeasurementId("GTM-TEST123")).toBe(false);
    expect(isGa4MeasurementId(undefined)).toBe(false);
  });

  it("reads only one exact, versioned consent decision", () => {
    const granted = encodeURIComponent(ANALYTICS_CONSENT_GRANTED);
    const denied = encodeURIComponent(ANALYTICS_CONSENT_DENIED);

    expect(readAnalyticsConsent(`njpbs-consent=${granted}`)).toBe("granted");
    expect(readAnalyticsConsent(`njpbs-consent=${denied}`)).toBe("denied");
    expect(readAnalyticsConsent("njpbs-consent=v2%3Aanalytics%3Dgranted")).toBeNull();
    expect(readAnalyticsConsent("njpbs-consent=v2:analytics=granted,mailchimp=granted,ads=denied")).toBeNull();
    expect(
      readAnalyticsConsent("njpbs-consent=v3:analytics=granted,mailchimp=granted,activecampaign=granted,ads=denied"),
    ).toBeNull();
    expect(readAnalyticsConsent(`njpbs-consent=${granted}; njpbs-consent=${denied}`)).toBeNull();
  });

  it("keeps automatic tools off when the browser blocks access to cookies", () => {
    const root = banner();
    const loadWisepops = vi.fn();
    (window as TestWindow).njpbsLoadWisepops = loadWisepops;
    const cookie = vi.spyOn(document, "cookie", "get").mockImplementation(() => {
      throw new DOMException("Cookie access is blocked", "SecurityError");
    });
    try {
      initAnalyticsConsent(root);
      expect(root.hidden).toBe(true);
      expect(loadWisepops).not.toHaveBeenCalled();
      expect(document.querySelector("script[data-njpbs-google-tag]")).toBeNull();
    } finally {
      cookie.mockRestore();
    }
  });

  it("does not load analytics or newsletter tools before a visitor grants consent", () => {
    const root = banner();
    const loadMailchimp = vi.fn();
    const loadWisepops = vi.fn();
    (window as TestWindow).njpbsLoadMailchimp = loadMailchimp;
    (window as TestWindow).njpbsLoadWisepops = loadWisepops;
    document.cookie = "mc_user_optin=false; Path=/";
    let googleTag: HTMLScriptElement | undefined;
    vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
      googleTag = nodes[0] as HTMLScriptElement;
    });
    initAnalyticsConsent(root);

    expect(root.hidden).toBe(false);
    expect(document.querySelector("script[data-njpbs-google-tag]")).toBeNull();
    expect(loadMailchimp).not.toHaveBeenCalled();
    expect(loadWisepops).not.toHaveBeenCalled();

    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();

    expect(root.hidden).toBe(true);
    expect(readAnalyticsConsent(document.cookie)).toBe("granted");
    expect(googleTag?.src).toBe("https://www.googletagmanager.com/gtag/js?id=G-TEST123456");
    expect(loadMailchimp).toHaveBeenCalledOnce();
    expect(loadWisepops).toHaveBeenCalledOnce();
    expect(document.cookie).not.toMatch(/mc_user_optin=(false|true)/);
    expect((window as TestWindow).dataLayer?.map((entry) => entry[0])).toEqual(["consent", "js", "config"]);
  });

  it("keeps space for the open panel at the page end", () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
      },
    );
    const root = banner();
    Object.defineProperty(root, "offsetHeight", { get: () => (root.hidden ? 0 : 386) });
    const space = () => document.documentElement.style.getPropertyValue("--consent-panel-height");
    initAnalyticsConsent(root);
    resized();
    expect(space()).toBe("386px");
    root.querySelector<HTMLButtonElement>("[data-consent-deny]")!.click();
    resized();
    expect(space()).toBe("0px");
  });

  it("honors GPC, stores denial, and never loads Google", () => {
    setGpc(true);
    const root = banner();
    const loadMailchimp = vi.fn();
    const loadWisepops = vi.fn();
    (window as TestWindow).njpbsLoadMailchimp = loadMailchimp;
    (window as TestWindow).njpbsLoadWisepops = loadWisepops;
    initAnalyticsConsent(root);

    expect(root.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>("[data-consent-choice]")!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>("[data-consent-gpc]")!.hidden).toBe(false);
    expect(readAnalyticsConsent(document.cookie)).toBe("denied");
    expect(document.querySelector("script[data-njpbs-google-tag]")).toBeNull();
    expect(loadMailchimp).not.toHaveBeenCalled();
    expect(loadWisepops).not.toHaveBeenCalled();
    expect(document.cookie).toContain("mc_user_optin=false");
  });

  it("removes GA cookies when a visitor denies analytics", () => {
    document.cookie = "_ga=GA1.1.123.456; Path=/";
    document.cookie = "_ga_TEST=GS1.1.123.1; Path=/";
    const root = banner();
    initAnalyticsConsent(root);
    root.querySelector<HTMLButtonElement>("[data-consent-deny]")!.click();

    expect(readAnalyticsConsent(document.cookie)).toBe("denied");
    expect(document.cookie).not.toContain("_ga=");
    expect(document.cookie).not.toContain("_ga_TEST=");
    expect(document.querySelector("script[data-njpbs-google-tag]")).toBeNull();
    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
  });

  it("keeps stored denial enforced and removes stale GA cookies", () => {
    document.cookie = `njpbs-consent=${encodeURIComponent(ANALYTICS_CONSENT_DENIED)}; Path=/`;
    document.cookie = "_ga=GA1.1.123.456; Path=/";

    const root = banner();
    initAnalyticsConsent(root);

    expect(root.hidden).toBe(true);
    expect(document.cookie).not.toContain("_ga=");
    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
  });

  it("disables Google transport when consent is revoked after a grant", () => {
    const root = banner();
    const createMailchimpCookie = vi.fn();
    const stopWisepops = vi.fn();
    (window as TestWindow).njpbsLoadMailchimp = vi.fn();
    (window as TestWindow).njpbsLoadWisepops = vi.fn();
    (window as TestWindow).njpbsStopWisepops = stopWisepops;
    (window as TestWindow).$mcSite = {
      createCookie: createMailchimpCookie,
      enableOptIn: vi.fn(),
    };
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);

    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(false);

    document.querySelector<HTMLButtonElement>("[data-consent-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-consent-deny]")!.click();

    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
    expect(createMailchimpCookie).toHaveBeenCalledWith("mc_user_optin", false, 365);
    expect(stopWisepops).toHaveBeenCalled();
  });

  it("shows the present choice when the reader opens the prompt again", () => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    const open = document.querySelector<HTMLButtonElement>("[data-consent-open]")!;
    const grant = root.querySelector<HTMLButtonElement>("[data-consent-grant]")!;
    const deny = root.querySelector<HTMLButtonElement>("[data-consent-deny]")!;
    expect(root.querySelector("[aria-pressed]")).toBeNull();

    grant.click();
    open.click();
    expect(root.hidden).toBe(false);
    expect(grant.getAttribute("aria-pressed")).toBe("true");
    expect(deny.getAttribute("aria-pressed")).toBe("false");

    deny.click();
    expect(root.hidden).toBe(true);
    expect(document.activeElement).toBe(open);
    open.click();
    expect(grant.getAttribute("aria-pressed")).toBe("false");
    expect(deny.getAttribute("aria-pressed")).toBe("true");
  });

  it("records search only under an active analytics grant without GPC", () => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    recordSiteSearch("before grant", 0);
    expect((window as TestWindow).dataLayer).toBeUndefined();

    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    recordSiteSearch("local news", 0);
    expect(Array.from((window as TestWindow).dataLayer!.at(-1)!)).toEqual([
      "event",
      "search",
      { search_term: "local news", results_count: 0 },
    ]);

    setGpc(true);
    recordSiteSearch("private query", 2);
    expect((window as TestWindow).dataLayer).toHaveLength(4);
  });

  it("records the PBS donation handoff only with an active analytics grant", () => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    document.body.insertAdjacentHTML(
      "beforeend",
      `
      <header><a href="${donateUrl}"><span>Donate</span></a></header>
      <main><a href="/give/">Learn about giving</a></main>
    `,
    );
    const donateLink = document.querySelector<HTMLAnchorElement>("header a")!;
    document.addEventListener("click", recordDonateClick);

    donateLink.querySelector("span")!.click();
    expect((window as TestWindow).dataLayer).toBeUndefined();

    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    document.querySelector<HTMLAnchorElement>("main a")!.click();
    donateLink.querySelector("span")!.click();
    const events = (window as TestWindow).dataLayer!.slice(3).map((entry) => Array.from(entry));
    expect(events).toEqual([
      ["event", "donate_cta_click", { placement: "header", currency: "USD" }],
      ["event", "donate_form_redirect", { placement: "header", currency: "USD" }],
    ]);

    setGpc(true);
    donateLink.click();
    expect((window as TestWindow).dataLayer).toHaveLength(5);
    document.removeEventListener("click", recordDonateClick);
  });

  it.each(["focus", "pageshow"])("rechecks shared denial on %s", (eventName) => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();

    document.cookie = `njpbs-consent=${encodeURIComponent(ANALYTICS_CONSENT_DENIED)}; Path=/`;
    window.dispatchEvent(new Event(eventName));

    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
    expect((window as TestWindow).dataLayer?.at(-1)?.[0]).toBe("consent");
    expect((window as TestWindow).dataLayer?.at(-1)?.[2]).toMatchObject({
      analytics_storage: "denied",
    });
  });

  it("stops transport and restores the consent prompt when the cookie disappears", () => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    document.cookie = "njpbs-consent=; Path=/; Max-Age=0";

    window.dispatchEvent(new Event("focus"));

    expect(readAnalyticsConsent(document.cookie)).toBeNull();
    expect(root.hidden).toBe(false);
    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
  });

  it("applies denial broadcasts from another page", () => {
    let receiveMessage: ((event: MessageEvent) => void) | undefined;
    const postMessage = vi.fn();
    class TestBroadcastChannel {
      constructor(name: string) {
        expect(name).toBe("njpbs-analytics-consent");
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === "message") receiveMessage = listener;
      }

      postMessage = postMessage;
      close(): void {}
    }
    vi.stubGlobal("BroadcastChannel", TestBroadcastChannel);
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();

    document.cookie = `njpbs-consent=${encodeURIComponent(ANALYTICS_CONSENT_DENIED)}; Path=/`;
    receiveMessage?.(new MessageEvent("message", { data: "denied" }));

    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
    expect(root.hidden).toBe(true);

    document.querySelector<HTMLButtonElement>("[data-consent-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-consent-deny]")!.click();
    expect(postMessage).toHaveBeenCalledWith("denied");
  });

  it("broadcasts a GPC denial during initialization", () => {
    const postMessage = vi.fn();
    class TestBroadcastChannel {
      addEventListener(): void {}
      postMessage = postMessage;
      close(): void {}
    }
    vi.stubGlobal("BroadcastChannel", TestBroadcastChannel);
    setGpc(true);

    initAnalyticsConsent(banner());

    expect(postMessage).toHaveBeenCalledWith("denied");
  });

  it("closes and reopens the consent channel across page cache navigation", () => {
    const channels: Array<{ close: ReturnType<typeof vi.fn> }> = [];
    class TestBroadcastChannel {
      close = vi.fn();
      addEventListener(): void {}
      postMessage(): void {}
      constructor() {
        channels.push(this);
      }
    }
    vi.stubGlobal("BroadcastChannel", TestBroadcastChannel);
    initAnalyticsConsent(banner());
    const current = channels.at(-1)!;

    window.dispatchEvent(new Event("pagehide"));
    expect(current.close).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pageshow"));
    expect(channels.length).toBeGreaterThan(1);
  });

  it("rechecks GPC before a visible page becomes active", () => {
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();

    setGpc(true);
    window.dispatchEvent(new Event("focus"));

    expect(readAnalyticsConsent(document.cookie)).toBe("denied");
    expect(root.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>("[data-consent-gpc]")!.hidden).toBe(false);
    expect((window as unknown as Record<string, unknown>)["ga-disable-G-TEST123456"]).toBe(true);
  });

  it("restores Mailchimp opt-in when a visitor grants after a denial", () => {
    document.cookie = `njpbs-consent=${encodeURIComponent(ANALYTICS_CONSENT_DENIED)}; Path=/`;
    const enableMailchimp = vi.fn(() => {
      document.cookie = "mc_user_optin=true; Path=/";
    });
    (window as TestWindow).$mcSite = {
      createCookie: vi.fn(),
      enableOptIn: enableMailchimp,
    };
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);

    document.querySelector<HTMLButtonElement>("[data-consent-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();

    expect(enableMailchimp).toHaveBeenCalledOnce();
    expect(document.cookie).toContain("mc_user_optin=true");
  });

  it("records an opt-out while the Mailchimp script is still loading", () => {
    const loadMailchimp = vi.fn();
    (window as TestWindow).njpbsLoadMailchimp = loadMailchimp;
    const root = banner();
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);

    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    document.querySelector<HTMLButtonElement>("[data-consent-open]")!.click();
    root.querySelector<HTMLButtonElement>("[data-consent-deny]")!.click();

    expect(loadMailchimp).toHaveBeenCalledOnce();
    expect(document.cookie).toContain("mc_user_optin=false");
  });
});

describe("underwriting proof-of-performance analytics", () => {
  function setupConsentedPage(markup: string) {
    document.body.innerHTML = `
      <aside data-analytics-consent data-measurement-id="G-TEST123456" hidden>
        <p data-consent-choice></p>
        <p data-consent-gpc hidden></p>
        <button data-consent-deny></button>
        <button data-consent-grant></button>
        <button data-consent-close hidden></button>
      </aside>
      ${markup}
    `;
    const root = document.querySelector<HTMLElement>("[data-analytics-consent]")!;
    vi.spyOn(document.head, "append").mockImplementation(() => undefined);
    initAnalyticsConsent(root);
    return root;
  }

  it("counts one click per page view, and only when consented, visible, and valid", () => {
    const root = setupConsentedPage(`
      <aside class="underwriting" data-underwriting-booking="sponsor-2027" data-underwriting-spot="in-article" data-underwriting-site="njpbs">
        <a class="underwriting__link" href="https://sponsor.example.org/"><img alt="Example Sponsor" /></a>
      </aside>
      <aside class="underwriting" hidden data-underwriting-booking="future-2027" data-underwriting-spot="banner" data-underwriting-site="spotlight">
        <a class="underwriting__link" href="https://future.example.org/"><img alt="Future Sponsor" /></a>
      </aside>
    `);
    const gtag = vi.fn();
    (window as TestWindow).gtag = gtag;
    const link = document.querySelector<HTMLAnchorElement>('[data-underwriting-booking="sponsor-2027"] a')!;
    const hiddenLink = document.querySelector<HTMLAnchorElement>('[data-underwriting-booking="future-2027"] a')!;

    // Denied/unset consent produces zero events.
    recordUnderwritingClick({ type: "click", button: 0, target: link } as unknown as MouseEvent);
    expect(gtag).not.toHaveBeenCalled();

    // Grant consent -> primary click sends select_promotion.
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    gtag.mockClear();
    recordUnderwritingClick({ type: "click", button: 0, target: link } as unknown as MouseEvent);
    expect(gtag).toHaveBeenCalledWith("event", "select_promotion", {
      promotion_id: "sponsor-2027",
      creative_slot: "in-article",
      creative_name: "njpbs",
      items: [
        {
          item_id: "sponsor-2027",
          promotion_id: "sponsor-2027",
          creative_slot: "in-article",
          creative_name: "njpbs",
        },
      ],
    });

    // A second click on the same spot is not counted again.
    gtag.mockClear();
    recordUnderwritingClick({ type: "click", button: 0, target: link } as unknown as MouseEvent);
    recordUnderwritingClick({ type: "auxclick", button: 1, target: link } as unknown as MouseEvent);
    expect(gtag).not.toHaveBeenCalled();

    // On another spot, a middle-button auxclick counts; a right-button auxclick does not.
    link.closest("aside")!.dataset.underwritingSpot = "banner";
    recordUnderwritingClick({ type: "auxclick", button: 2, target: link } as unknown as MouseEvent);
    expect(gtag).not.toHaveBeenCalled();
    recordUnderwritingClick({ type: "auxclick", button: 1, target: link } as unknown as MouseEvent);
    expect(gtag).toHaveBeenCalledTimes(1);
    link.closest("aside")!.dataset.underwritingSpot = "rail";

    // Hidden booking click is ignored.
    gtag.mockClear();
    recordUnderwritingClick({ type: "click", button: 0, target: hiddenLink } as unknown as MouseEvent);
    expect(gtag).not.toHaveBeenCalled();

    // GPC blocks events even after grant.
    setGpc(true);
    recordUnderwritingClick({ type: "click", button: 0, target: link } as unknown as MouseEvent);
    expect(gtag).not.toHaveBeenCalled();
  });

  it("counts a view once per booking, spot and site after one unbroken second with consent, visibility, and a loaded creative", () => {
    vi.useFakeTimers();
    const root = setupConsentedPage(`
      <aside class="underwriting" data-underwriting-booking="sponsor-2027" data-underwriting-spot="rail" data-underwriting-site="njpbs">
        <a class="underwriting__link" href="https://sponsor.example.org/"><img alt="Example Sponsor" /></a>
      </aside>
      <aside class="underwriting" data-underwriting-booking="sponsor-2027" data-underwriting-spot="rail" data-underwriting-site="njpbs">
        <a class="underwriting__link" href="https://sponsor.example.org/"><img alt="Example Sponsor" /></a>
      </aside>
      <aside class="underwriting" hidden data-underwriting-booking="sponsor-2027" data-underwriting-spot="in-article" data-underwriting-site="spotlight">
        <a class="underwriting__link" href="https://sponsor.example.org/"><img alt="Example Sponsor in-article" /></a>
      </aside>
    `);
    const slots = [...document.querySelectorAll<HTMLElement>("aside[data-underwriting-booking]")];
    const imgs = [...document.querySelectorAll<HTMLImageElement>("aside[data-underwriting-booking] img")];
    const setImageLoaded = (img: HTMLImageElement, complete: boolean, naturalWidth: number) => {
      Object.defineProperty(img, "complete", { configurable: true, value: complete });
      Object.defineProperty(img, "naturalWidth", { configurable: true, value: naturalWidth });
    };
    for (const img of imgs) {
      vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
        width: 300,
        height: 250,
        top: 0,
        left: 0,
        bottom: 250,
        right: 300,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
    }
    setImageLoaded(imgs[0], true, 300);
    setImageLoaded(imgs[1], true, 300);
    // Third creative starts unloaded (lazy image).
    setImageLoaded(imgs[2], false, 0);

    let ioCallback: IntersectionObserverCallback | undefined;
    const unobserved: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          ioCallback = callback;
        }
        observe = vi.fn();
        unobserve = vi.fn((el: Element) => unobserved.push(el));
        disconnect = vi.fn();
      },
    );

    const gtag = vi.fn();
    (window as TestWindow).gtag = gtag;
    const stop = initUnderwritingImpressions();

    const see = (index: number, ratio: number) =>
      ioCallback?.(
        [
          {
            target: imgs[index],
            isIntersecting: ratio > 0,
            intersectionRatio: ratio,
          } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );

    // Partial visibility (< 0.5) does not record.
    ioCallback?.(
      [{ target: imgs[0], isIntersecting: true, intersectionRatio: 0.3 } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    vi.advanceTimersByTime(5000);
    expect(gtag).not.toHaveBeenCalled();

    // Full visibility before consent is remembered but not sent yet.
    ioCallback?.(
      [
        { target: imgs[0], isIntersecting: true, intersectionRatio: 0.75 } as unknown as IntersectionObserverEntry,
        { target: imgs[1], isIntersecting: true, intersectionRatio: 0.9 } as unknown as IntersectionObserverEntry,
        { target: imgs[2], isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
    vi.advanceTimersByTime(5000);
    expect(gtag).not.toHaveBeenCalled();

    // Consent starts the second. Scrolling away or hiding the tab starts it again.
    const views = () => gtag.mock.calls.filter((call) => call[0] === "event" && call[1] === "view_promotion");
    root.querySelector<HTMLButtonElement>("[data-consent-grant]")!.click();
    vi.advanceTimersByTime(999);
    see(0, 0.2);
    see(1, 0);
    vi.advanceTimersByTime(5000);
    expect(views()).toHaveLength(0);
    see(0, 0.75);
    see(1, 0.9);
    vi.advanceTimersByTime(900);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5000);
    expect(views()).toHaveLength(0);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(999);
    expect(views()).toHaveLength(0);

    // A full second counts once for the two rail copies.
    vi.advanceTimersByTime(1);
    const promotionCalls = views();
    expect(promotionCalls).toHaveLength(1);
    expect(promotionCalls[0][2]).toEqual({
      promotion_id: "sponsor-2027",
      creative_slot: "rail",
      creative_name: "njpbs",
      items: [
        {
          item_id: "sponsor-2027",
          promotion_id: "sponsor-2027",
          creative_slot: "rail",
          creative_name: "njpbs",
        },
      ],
    });

    // Unhiding the third slot while image has not loaded yet does not record.
    slots[2].hidden = false;
    ioCallback?.(
      [{ target: imgs[2], isIntersecting: true, intersectionRatio: 0.8 } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    vi.advanceTimersByTime(5000);
    expect(views()).toHaveLength(1);

    // Broken image (complete=true, naturalWidth=0) does not record.
    setImageLoaded(imgs[2], true, 0);
    imgs[2].dispatchEvent(new Event("load"));
    vi.advanceTimersByTime(5000);
    expect(views()).toHaveLength(1);

    // Once image loads with non-zero naturalWidth, impression fires once.
    setImageLoaded(imgs[2], true, 300);
    ioCallback?.(
      [{ target: imgs[2], isIntersecting: true, intersectionRatio: 0.8 } as unknown as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    vi.advanceTimersByTime(1000);
    const allViews = views();
    expect(allViews).toHaveLength(2);
    expect(allViews[1][2]).toMatchObject({
      promotion_id: "sponsor-2027",
      creative_slot: "in-article",
      creative_name: "spotlight",
    });

    stop();
    vi.useRealTimers();
  });
});
