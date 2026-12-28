// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { ReplyRelayState, type Env, type OutgoingMessage } from "../worker-reply-relay/index";
import { MAX_MESSAGE_BYTES } from "../worker-reply-relay/message";
import { DAILY_CAP, THREAD_LIFETIME_MS } from "../worker-reply-relay/state";

const STATION = "news@station.example.org";
const ANSWERS = "news@reply.station.example.org";
const STAFF = "private.person@mail.example.org";
const VIEWER = "jose@viewer.example.org";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/reply-relay/${name}.eml`, import.meta.url), "utf8");

function fakeState() {
  type Entry = { records: Map<string, unknown>; alarm: number | null; object: ReplyRelayState };
  const objects = new Map<string, Entry>();
  const open = (name: string): Entry => {
    const existing = objects.get(name);
    if (existing) return existing;
    const entry = { records: new Map<string, unknown>(), alarm: null as number | null } as Entry;
    entry.object = new ReplyRelayState({
      storage: {
        get: async <T>(key: string) => structuredClone(entry.records.get(key)) as T | undefined,
        put: async (key, value) => void entry.records.set(key, structuredClone(value)),
        deleteAll: async () => entry.records.clear(),
        getAlarm: async () => entry.alarm,
        setAlarm: async (time) => void (entry.alarm = time),
      },
    });
    objects.set(name, entry);
    return entry;
  };
  // The runtime holds back other requests to an object while its storage is busy.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>) => {
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  };
  return {
    objects,
    namespace: {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        fetch: (request: Request) => inTurn(() => open(id as string).object.fetch(request)),
      }),
    },
  };
}

const newKey = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

function setup() {
  const state = fakeState();
  /** The Message-ID of each sent message, in the form that Cloudflare documents. */
  const sentIds: string[] = [];
  const send = vi.fn<(message: OutgoingMessage) => Promise<unknown>>(async ({ from }) => {
    sentIds.push(`<aB3xK9mP2qR5sT8uV0wX1yZ4cD6fG7hJ${sentIds.length}@${from.email.split("@")[1]}>`);
    return { messageId: sentIds.at(-1) };
  });
  const env: Env = {
    EMAIL: { send },
    RELAY_STATE: state.namespace,
    RELAY_ADDRESSES_JSON: JSON.stringify({ [STATION]: { name: "Staff Name", email: STAFF } }),
    RELAY_KEYS_JSON: JSON.stringify({ current: "k1", keys: { k1: newKey() } }),
    RELAY_ANSWER_DOMAIN: "reply.station.example.org",
  };
  const deliver = async (
    raw: string,
    { from = VIEWER, to = STATION, rawSize = raw.length, forward = vi.fn(async () => {}) } = {},
  ) => {
    const bytes = new TextEncoder().encode(raw.replace(/\r?\n/g, "\r\n"));
    const headers = new Headers();
    for (const line of raw.split(/\r?\n\r?\n/)[0].split(/\r?\n(?!\s)/)) {
      headers.append(line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).replace(/\s+/g, " "));
    }
    const setReject = vi.fn();
    await worker.email({ from, to, headers, raw: new Blob([bytes]).stream(), rawSize, setReject, forward }, env);
    return { forward, refusal: setReject.mock.calls[0]?.[0] as string | undefined };
  };
  /** The random part of the relay's own message ID in the newest message to staff. */
  const newestToken = () => /.*<reply-relay\.([a-z2-7]{32})@/.exec(send.mock.calls.at(-1)![0].headers.References)![1];
  /** Relays one viewer message and returns what its answer has to name. */
  const relay = async (raw = fixture("viewer-message"), options = {}) => {
    await deliver(raw, options);
    const token = newestToken();
    send.mockClear();
    return token;
  };
  const answer = (raw: string, token: string, options = {}) =>
    deliver(raw.replaceAll("TOKEN", token), { from: STAFF, to: ANSWERS, ...options });
  return { ...state, send, sentIds, env, deliver, newestToken, relay, answer };
}

let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void logs.push(line));
});
afterEach(() => {
  expect(logs.join("\n")).not.toMatch(/@|example|Programaci|empieza/);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("mail to a station address", () => {
  it("becomes a message from the station with the sender, content and thread intact", async () => {
    const { deliver, send } = setup();
    const { forward, refusal } = await deliver(fixture("viewer-message"), { to: "News+tag@station.example.org" });

    expect(refusal).toBeUndefined();
    expect(forward).not.toHaveBeenCalled();
    const sent = send.mock.calls[0][0];
    expect(sent).toMatchObject({
      to: STAFF,
      from: { name: "José Núñez via NJ PBS", email: ANSWERS },
      subject: "Programación del sábado 📺",
      headers: {
        "In-Reply-To": "<earlier-answer@station.example.org>",
        References: expect.stringMatching(
          /^<question-1@viewer\.example\.org> <earlier-answer@station\.example\.org> <question-2@viewer\.example\.org> <reply-relay\.[a-z2-7]{32}@reply\.station\.example\.org>$/,
        ),
      },
    });
    // A normal Reply goes to From. No address in the message has a code.
    expect(Object.keys(sent).sort()).toEqual(["attachments", "from", "headers", "html", "subject", "text", "to"]);
    const line = `[NJ PBS mail: from ${VIEWER} to ${STATION}.]`;
    expect(sent.text).toMatch(/¿A qué hora empieza el programa\?/);
    expect(sent.text!.startsWith(`${line}\n\n`)).toBe(true);
    expect(sent.html).toMatch(/<body><div [^>]*>\[NJ PBS mail:[^\]]*\]<\/div><p>¿A qué hora/);
    expect(sent.attachments).toEqual([
      {
        filename: "attachment",
        type: "image/png",
        disposition: "inline",
        contentId: "logo@viewer",
        content: expect.any(ArrayBuffer),
      },
      {
        filename: "horario.pdf",
        type: "application/pdf",
        disposition: "attachment",
        content: expect.any(ArrayBuffer),
      },
    ]);
    expect(Buffer.from(sent.attachments[1].content as ArrayBuffer).toString()).toBe("%PDF-1.4\n");
  });

  it("sends the answer to a Reply-To address and shows it", async () => {
    const { deliver, send, answer, newestToken } = setup();
    await deliver(fixture("viewer-message").replace("Subject:", "Reply-To: writer@form.example.org\nSubject:"));
    expect(send.mock.calls[0][0].text).toContain("Your reply goes to writer@form.example.org.");
    await answer(fixture("gmail-answer"), newestToken());
    expect(send.mock.calls[1][0].to).toBe("writer@form.example.org");
  });

  it.each([
    ["a bounce", (raw: string) => raw, { from: "" }],
    ["an automatic reply", (raw: string) => `Auto-Submitted: auto-replied\n${raw}`, {}],
    ["bulk mail", (raw: string) => `Precedence: bulk\n${raw}`, {}],
    ["a mailing list", (raw: string) => `List-Id: <list.example.org>\n${raw}`, {}],
    ["two From addresses", (raw: string) => raw.replace("From: ", "From: second@example.org, "), {}],
    ["a message over the size limit", (raw: string) => raw, { rawSize: MAX_MESSAGE_BYTES + 1 }],
    ["a Reply-To of the station itself", (raw: string) => `Reply-To: ${STATION}\n${raw}`, {}],
    ["a Reply-To of the answer address", (raw: string) => `Reply-To: ${ANSWERS}\n${raw}`, {}],
  ])("forwards %s unchanged", async (_name, change, options) => {
    const { deliver, send } = setup();
    const { forward, refusal } = await deliver(change(fixture("viewer-message")), options);
    expect(refusal).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(forward).toHaveBeenCalledExactlyOnceWith(STAFF, expect.any(Headers));
  });

  it("forwards when sending fails, and asks for a retry when forwarding fails too", async () => {
    const { deliver, send } = setup();
    send.mockRejectedValue(Object.assign(new Error(`refused ${VIEWER}`), { code: "E_DAILY_LIMIT_EXCEEDED" }));
    expect((await deliver(fixture("viewer-message"))).forward).toHaveBeenCalledOnce();
    const forward = vi.fn(async () => Promise.reject(new Error(`refused ${STAFF}`)));
    const another = fixture("viewer-message").replace("question-2@", "question-3@");
    await expect(deliver(another, { forward })).rejects.toThrow(/^njpbs-reply-relay: forwarding/);
  });

  it("reaches staff once when the mail server delivers it again", async () => {
    const { deliver, send } = setup();
    const raw = fixture("viewer-message");
    await deliver(raw);
    const again = await deliver(`Received: from second-try.example.org; Sun, 27 Dec 2026 17:00:00 +0000\n${raw}`);
    expect(again.refusal).toBeUndefined();
    expect(again.forward).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();

    // A sender's program can use one message ID for different messages.
    await deliver(raw.replace("JVBERi0xLjQK", "JVBERi0xLjcK"));
    await deliver(raw.replace("Subject:", "Reply-To: writer@form.example.org\nSubject:"));
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("forwards an automatic message once when it is delivered again", async () => {
    const { deliver } = setup();
    const raw = `Precedence: bulk\n${fixture("viewer-message")}`;
    expect((await deliver(raw)).forward).toHaveBeenCalledOnce();
    expect((await deliver(raw)).forward).not.toHaveBeenCalled();
  });

  it("forwards a message over the size limit each time, because its content is not compared", async () => {
    const { deliver } = setup();
    const large = { rawSize: MAX_MESSAGE_BYTES + 1 };
    expect((await deliver(fixture("viewer-message"), large)).forward).toHaveBeenCalledOnce();
    expect((await deliver(fixture("viewer-message"), large)).forward).toHaveBeenCalledOnce();
  });

  it("asks for a retry while the first delivery is still being sent", async () => {
    const { deliver, send } = setup();
    let finish = () => {};
    send.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
    const first = deliver(fixture("viewer-message"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await expect(deliver(fixture("viewer-message"))).rejects.toThrow("the same message is being sent");
    finish();
    await first;
    await deliver(fixture("viewer-message"));
    expect(send).toHaveBeenCalledOnce();
  });

  it("delivers again after a failure and when the store is down", async () => {
    const { deliver, send, env } = setup();
    send.mockRejectedValueOnce(new Error("down"));
    const forward = vi.fn(async () => Promise.reject(new Error("down")));
    await expect(deliver(fixture("viewer-message"), { forward })).rejects.toThrow(/forwarding failed/);
    await deliver(fixture("viewer-message"));
    expect(send).toHaveBeenCalledTimes(2);

    env.RELAY_STATE = { idFromName: (name) => name, get: () => ({ fetch: () => Promise.reject(new Error("down")) }) };
    expect((await deliver(fixture("viewer-message"))).forward).toHaveBeenCalledOnce();
  });

  it("stops a copy that comes back", async () => {
    const { deliver, send } = setup();
    const result = await deliver(`X-NJPBS-Reply-Relay: 1\n${fixture("viewer-message")}`);
    expect(result.refusal).toMatch(/already passed/);
    expect(result.forward).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("asks for a retry when the address is not configured", async () => {
    const { deliver } = setup();
    await expect(deliver(fixture("viewer-message"), { to: "other@station.example.org" })).rejects.toThrow(
      /not configured/,
    );
  });
});

describe("the sender check of mail to a station address", () => {
  const results = (value: string) => (raw: string) =>
    raw.replace(/^Authentication-Results: [^\n]*\n(\s[^\n]*\n)*/, value && `Authentication-Results: ${value}\n`);
  const NONE = "mx.cloudflare.net; dmarc=none header.from=viewer.example.org";

  it.each([
    ["a failed DMARC check with a forged pass below it", () => fixture("viewer-forged")],
    [
      "a failed DMARC check with an SPF pass",
      results(
        "mx.cloudflare.net; dmarc=fail header.from=viewer.example.org; spf=pass smtp.mailfrom=jose@viewer.example.org",
      ),
    ],
    [
      "a DMARC result that is no answer",
      results("mx.cloudflare.net; dmarc=temperror; dkim=pass header.d=viewer.example.org"),
    ],
    ["no results", results("")],
    ["results from another server", results("mx.example.org; dmarc=pass header.from=viewer.example.org")],
    [
      "no DMARC, SPF or DKIM",
      results(`${NONE}; dkim=fail header.d=viewer.example.org; spf=none smtp.mailfrom=jose@viewer.example.org`),
    ],
    [
      "no DMARC and passes for another domain",
      results(
        `${NONE}; dkim=pass header.d=evil.example.net; spf=pass smtp.mailfrom=viewer.example.org@evil.example.net`,
      ),
    ],
    [
      "no DMARC and a pass inside a quoted value",
      results(`${NONE}; spf=pass smtp.mailfrom="x smtp.mailfrom=jose@viewer.example.org "@evil.example.net`),
    ],
    ["no DMARC and an SPF pass for the server name only", results(`${NONE}; spf=pass smtp.helo=viewer.example.org`)],
  ])("is forwarded unchanged with %s", async (_name, change) => {
    const { deliver, send, objects } = setup();
    const { forward, refusal } = await deliver(change(fixture("viewer-message")));
    expect(forward).toHaveBeenCalledExactlyOnceWith(STAFF, expect.any(Headers));
    expect(refusal).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect([...objects.keys()].filter((name) => name.startsWith("thread:"))).toEqual([]);
  });

  it("is not accepted when the mail service refuses to forward mail without a proven sender", async () => {
    const { deliver, send } = setup();
    const forward = vi.fn(async () => Promise.reject(new Error(`refused ${STAFF}`)));
    await expect(deliver(fixture("viewer-forged"), { forward })).rejects.toThrow(/^njpbs-reply-relay: forwarding/);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ["SPF", `${NONE}; spf=none smtp.helo=mail.example.net; spf=pass smtp.mailfrom=bounce@mail.viewer.example.org`],
    ["DKIM", `${NONE}; dkim=pass header.d=viewer.example.org header.s=s1; spf=fail smtp.mailfrom=a@evil.example.net`],
    ["DKIM and no DMARC result", "mx.cloudflare.net; dkim=pass header.d=viewer.example.org"],
  ])("is relayed for a domain without DMARC after a pass of %s", async (_name, value) => {
    const { deliver, send } = setup();
    const { forward } = await deliver(results(value)(fixture("viewer-message")));
    expect(forward).not.toHaveBeenCalled();
    expect(send.mock.calls[0][0].from.name).toBe("José Núñez via NJ PBS");
  });
});

describe("an answer from staff", () => {
  it("reaches the original sender from the station without the private address or the top line", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    expect((await answer(fixture("gmail-answer"), token)).refusal).toBeUndefined();

    expect(send).toHaveBeenCalledOnce();
    const sent = send.mock.calls[0][0];
    expect(sent).toMatchObject({
      to: VIEWER,
      from: { name: "Staff Name", email: STATION },
      subject: "Re: Programación del sábado 📺",
      headers: {
        "In-Reply-To": "<question-2@viewer.example.org>",
        References:
          "<question-1@viewer.example.org> <earlier-answer@station.example.org> <question-2@viewer.example.org>",
      },
    });
    const everything = JSON.stringify(sent);
    expect(everything).not.toMatch(/private\.person|mail\.(station\.)?example\.org|reply-relay|NJ PBS mail:/i);
    expect(sent.text).toContain("Empieza a las 8.");
    expect(sent.text).toContain("> ¿A qué hora empieza el programa?");
    expect(sent.text).toContain(`Private Nickname <${STATION}>`);
    expect(sent.html).toContain(`<a href="mailto:${STATION}">${STATION}<wbr></a>`);
    expect(sent.html).toContain("<p>¿A qué hora empieza el programa?</p>");
  });

  it("keeps an attachment", async () => {
    const { relay, answer, send } = setup();
    await answer(fixture("gmail-answer-attachment"), await relay());
    const [file] = send.mock.calls[0][0].attachments;
    expect(file).toMatchObject({ filename: "programación.pdf", type: "application/pdf", disposition: "attachment" });
    expect(Buffer.from(file.content as ArrayBuffer).toString()).toBe("%PDF-1.4\n");
  });

  it("sends two answers that differ only in the attached file", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    const raw = fixture("gmail-answer-attachment").replace(/^Message-ID: .*\n/m, "");
    await answer(raw, token);
    await answer(raw.replace("JVBERi0xLjQK", "JVBERi0xLjcK"), token);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends an answer that has only HTML without a placeholder text", async () => {
    const { relay, answer, send } = setup();
    const raw = fixture("gmail-answer").replace(/--alt\nContent-Type: text\/plain[^]*?(?=--alt\n)/, "");
    await answer(raw, await relay());
    expect(send.mock.calls[0][0].text).toBeUndefined();
    expect(send.mock.calls[0][0].html).toContain("Empieza a las 8.");
  });

  it("cannot add a header or a recipient through an encoded subject", async () => {
    const { relay, answer, send } = setup();
    const raw = fixture("gmail-answer-attachment").replace(
      "Subject: Re: Schedule",
      "Subject: =?UTF-8?Q?Re:_Schedule=0D=0ABcc:_victim@example.org?=",
    );
    await answer(raw, await relay());
    const sent = send.mock.calls[0][0];
    expect(sent.subject).toBe("Re: Schedule Bcc: victim@example.org");
    expect(Object.keys(sent).sort()).toEqual(["attachments", "from", "headers", "subject", "text", "to"]);
  });

  const forgedResults = "Authentication-Results: mx.cloudflare.net; dmarc=fail header.from=mail.example.org\n";
  it.each<[string, (raw: string) => string, object, RegExp]>([
    [
      "a forged From",
      (raw) => raw.replaceAll("header.from=mail.example.org", "header.from=evil.example.org"),
      {},
      /did not prove/,
    ],
    ["a forged Authentication-Results field", (raw) => forgedResults + raw, {}, /did not prove/],
    ["results from another server", (raw) => raw.replace("mx.cloudflare.net;", "mx.example.org;"), {}, /did not prove/],
    [
      "a pass inside a quoted value",
      (raw) =>
        `Authentication-Results: mx.cloudflare.net; spf=pass smtp.mailfrom="a; dmarc=pass header.from=mail.example.org"\n${raw}`,
      {},
      /did not prove/,
    ],
    ["no results", (raw) => raw.replace(/^Authentication-Results: [^\n]*\n(\s[^\n]*\n)*/, ""), {}, /did not prove/],
    [
      "another person who answers the copy",
      (raw) => raw.replaceAll(STAFF, "colleague@mail.example.org"),
      { from: "colleague@mail.example.org" },
      /only takes answers/,
    ],
    ["another envelope sender", (raw) => raw, { from: "colleague@mail.example.org" }, /only takes answers/],
    ["a second From field", (raw) => `From: other@example.org\n${raw}`, {}, /only takes answers/],
    ["a Cc recipient", (raw) => `Cc: victim@example.org\n${raw}`, {}, /more than one recipient/],
    ["a second To recipient", (raw) => raw.replace(/^To: /m, "To: victim@example.org, "), {}, /more than one/],
    ["an out-of-office answer", (raw) => `Auto-Submitted: auto-replied\n${raw}`, {}, /Automatic/],
    ["a mailing list copy", (raw) => `List-Id: <list.example.org>\n${raw}`, {}, /Automatic/],
    ["bulk mail", (raw) => `Precedence: bulk\n${raw}`, {}, /Automatic/],
    ["a bounce", (raw) => raw, { from: "" }, /Automatic/],
    ["a loop", (raw) => `X-NJPBS-Reply-Relay: 1\n${raw}`, {}, /already passed/],
    ["a message over the size limit", (raw) => raw, { rawSize: MAX_MESSAGE_BYTES + 1 }, /larger than 20 MB/],
  ])("refuses %s with a reason", async (_name, change, options, reason) => {
    const { relay, answer, send } = setup();
    const { refusal, forward } = await answer(change(fixture("gmail-answer")), await relay(), options);
    expect(refusal).toMatch(reason);
    expect(refusal).toMatch(/^[\x20-\x7e]+$/);
    expect(send).not.toHaveBeenCalled();
    expect(forward).not.toHaveBeenCalled();
  });

  it("refuses an answer without a usable record", async () => {
    const { relay, answer, send, env, objects } = setup();
    const raw = fixture("gmail-answer");
    const token = await relay();
    const invalid = /not sent to anyone.*last 90 days/;
    expect((await answer(raw, "a".repeat(32))).refusal).toMatch(invalid);

    const [, stored] = [...objects].find(([name]) => name.startsWith("thread:") && objects.get(name)!.records.size)!;
    const original = structuredClone(stored.records.get("thread")) as { sealed: { data: string }; expires: number };
    const data = (original.sealed.data[0] === "A" ? "B" : "A") + original.sealed.data.slice(1);
    stored.records.set("thread", { ...original, sealed: { ...original.sealed, data } });
    expect((await answer(raw, token)).refusal).toMatch(invalid);
    stored.records.set("thread", original);

    const list = env.RELAY_ADDRESSES_JSON;
    env.RELAY_ADDRESSES_JSON = JSON.stringify({
      [STATION]: { name: "Successor", email: "new@mail.example.org" },
    });
    expect((await answer(raw, token)).refusal).toMatch(/only takes answers/);
    env.RELAY_ADDRESSES_JSON = list;

    vi.useFakeTimers({ now: Date.now() + THREAD_LIFETIME_MS + 1, toFake: ["Date"] });
    expect((await answer(raw, token)).refusal).toMatch(invalid);
    await stored.object.alarm();
    expect(stored.records.size).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts a record from before a key change until the old key is removed", async () => {
    const { relay, answer, send, env } = setup();
    const token = await relay();
    const { keys } = JSON.parse(env.RELAY_KEYS_JSON) as { keys: Record<string, string> };
    env.RELAY_KEYS_JSON = JSON.stringify({ current: "k2", keys: { ...keys, k2: newKey() } });
    // Some mail programs change the case of an address.
    const raw = fixture("gmail-answer").replace("<news@mail", "<News@mail");
    await answer(raw, token, { to: "News@reply.station.example.org" });
    expect(send).toHaveBeenCalledOnce();
    env.RELAY_KEYS_JSON = JSON.stringify({ current: "k2", keys: { k2: newKey() } });
    expect((await answer(fixture("gmail-answer"), token)).refusal).toMatch(/not sent to anyone/);
  });

  it("stores no readable address, subject or content", async () => {
    const { relay, answer, objects } = setup();
    await answer(fixture("gmail-answer"), await relay());
    const stored = JSON.stringify([...objects].map(([name, { records }]) => [name, ...records]));
    expect(stored).not.toMatch(/@|example\.org|Empieza|Programaci/);
  });

  it("sends one answer once when it is delivered twice at the same time", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    let finish = () => {};
    send.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
    const first = answer(fixture("gmail-answer"), token);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await expect(answer(fixture("gmail-answer"), token)).rejects.toThrow("the same answer is being sent");
    finish();
    await first;
    expect((await answer(fixture("gmail-answer"), token)).refusal).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
  });

  it("stops at the daily cap", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    const results = await Promise.all(
      Array.from({ length: DAILY_CAP + 5 }, (_, index) =>
        answer(fixture("gmail-answer").replace("answer-1@", `answer-${index}@`), token),
      ),
    );
    expect(send).toHaveBeenCalledTimes(DAILY_CAP);
    expect(results.filter(({ refusal }) => refusal?.includes(`limit is ${DAILY_CAP}`))).toHaveLength(5);
    vi.useFakeTimers({ now: Date.now() + 24 * 60 * 60 * 1000 + 1, toFake: ["Date"] });
    expect((await answer(fixture("gmail-answer"), token)).refusal).toBeUndefined();
  });

  it("asks for a retry after a temporary failure and sends a repeated delivery once", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    send.mockRejectedValueOnce(Object.assign(new Error(VIEWER), { code: "E_RATE_LIMIT_EXCEEDED" }));
    await expect(answer(fixture("gmail-answer"), token)).rejects.toThrow("njpbs-reply-relay: sending failed");
    await answer(fixture("gmail-answer"), token);
    expect((await answer(fixture("gmail-answer"), token)).refusal).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("refuses when the mail service will never accept the answer", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    send.mockRejectedValueOnce(Object.assign(new Error(VIEWER), { code: "E_RECIPIENT_SUPPRESSED" }));
    expect((await answer(fixture("gmail-answer"), token)).refusal).toMatch(/mail service refused/);
  });
});

describe("the message that an answer belongs to", () => {
  const ANSWER = fixture("gmail-answer");
  const withParent = (inReplyTo: string | undefined, references: string | undefined) =>
    ANSWER.replace(/^References: .*\n/m, references ? `References: ${references}\n` : "").replace(
      /^In-Reply-To: .*\n/m,
      inReplyTo ? `In-Reply-To: ${inReplyTo}\n` : "",
    );
  /** The same message ID, DMARC pass and thread headers, from a different person. */
  const SECOND = fixture("viewer-message").replaceAll("jose@", "mallory@");
  const THREAD =
    "<question-1@viewer.example.org> <question-2@viewer.example.org> <reply-relay.TOKEN@reply.station.example.org>";

  it("stays the same when a second person repeats the message ID", async () => {
    const { relay, answer, send } = setup();
    const first = await relay();
    const second = await relay(SECOND, { from: "mallory@viewer.example.org" });
    await answer(ANSWER, first);
    await answer(ANSWER.replace("answer-1@", "answer-9@"), second);
    expect(send.mock.calls.map(([{ to }]) => to)).toEqual([VIEWER, "mallory@viewer.example.org"]);
  });

  it("cannot be changed by thread headers that another sender forged", async () => {
    const { relay, answer, send, deliver, newestToken } = setup();
    const first = await relay();
    // Even a sender who knows the relay's ID of another message gets only their own answer.
    const known = `<reply-relay.${first}@reply.station.example.org>`;
    const forged = SECOND.replace(
      /^References: .*$/m,
      `References: ${known} <copy@x.example.org> <y@x.example.org>`,
    ).replace(/^In-Reply-To: .*$/m, "In-Reply-To: <y@x.example.org>");
    await deliver(forged, { from: "mallory@viewer.example.org" });
    const { References } = send.mock.calls[0][0].headers;
    const second = newestToken();
    expect(second).not.toBe(first);
    await answer(withParent("<copy-2@station.example.org>", `${References} <copy-2@station.example.org>`), second);
    expect(send.mock.calls[1][0].to).toBe("mallory@viewer.example.org");
    expect(JSON.stringify(send.mock.calls[1][0])).not.toContain("reply-relay.");
  });

  it("is found without In-Reply-To", async () => {
    const { relay, answer, send, sentIds } = setup();
    const token = await relay();
    expect((await answer(withParent(undefined, `${THREAD} ${sentIds[0]}`), token)).refusal).toBeUndefined();
    expect(send.mock.calls[0][0].to).toBe(VIEWER);
  });

  it.each([
    ["no thread headers", undefined, undefined],
    ["only In-Reply-To", "<relayed-copy@station.example.org>", undefined],
    ["only the sender's own message ID", "<question-2@viewer.example.org>", "<question-2@viewer.example.org>"],
    ["a parent that References does not have", "<other@x.example.org>", `${THREAD} <copy@station.example.org>`],
    ["two parents", "<copy@station.example.org> <other@x.example.org>", `${THREAD} <copy@station.example.org>`],
    [
      "a later message of another person",
      "<z@x.example.org>",
      `${THREAD} <copy@station.example.org> <z@x.example.org>`,
    ],
  ])("is unclear with %s, so nothing is sent", async (_name, inReplyTo, references) => {
    const { relay, answer, send } = setup();
    const result = await answer(withParent(inReplyTo, references), await relay());
    expect(result.refusal).toMatch(/not sent to anyone.*press Reply/);
    expect(result.forward).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("can be the staff member's own earlier answer", async () => {
    const { relay, answer, send } = setup();
    const token = await relay();
    await answer(ANSWER, token);
    const chain = `${THREAD} <relayed-copy@station.example.org> <answer-1@mail.example.org>`;
    const next = withParent("<answer-1@mail.example.org>", chain).replace(
      "Message-ID: <answer-1@",
      "Message-ID: <next@",
    );
    expect((await answer(next, token)).refusal).toBeUndefined();
    expect(send.mock.calls[1][0]).toMatchObject({ to: VIEWER, headers: send.mock.calls[0][0].headers });
  });

  it("is recorded before the answer leaves, so a store that is down causes a retry", async () => {
    const { relay, answer, send, env } = setup();
    const token = await relay();
    const { idFromName, get } = env.RELAY_STATE;
    const down = async (request: Request) => {
      const { operation } = (await request.clone().json()) as { operation: string };
      return operation === "store" ? new Response(null, { status: 500 }) : undefined;
    };
    env.RELAY_STATE = {
      idFromName,
      get: (id) => ({ fetch: async (request) => (await down(request)) ?? get(id).fetch(request) }),
    };
    await expect(answer(ANSWER, token)).rejects.toThrow("relay state unavailable");
    expect(send).not.toHaveBeenCalled();
    env.RELAY_STATE = { idFromName, get };
    expect((await answer(ANSWER, token)).refusal).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
  });

  it("is the newest message after the outside person answered back", async () => {
    const { relay, answer, send, deliver, newestToken } = setup();
    await answer(ANSWER, await relay());
    const back = fixture("viewer-message")
      .replace("<question-2@", "<question-3@")
      .replace(/^In-Reply-To: .*$/m, "In-Reply-To: <sent-1@station.example.org>")
      .replace(
        /^References: .*$/m,
        `References: ${send.mock.calls[0][0].headers.References} <sent-1@station.example.org>`,
      );
    await deliver(back);
    const { References } = send.mock.calls[1][0].headers;
    await answer(
      withParent("<copy-2@station.example.org>", `${References} <copy-2@station.example.org>`),
      newestToken(),
    );
    expect(send.mock.calls[2][0]).toMatchObject({
      to: VIEWER,
      headers: {
        "In-Reply-To": "<question-3@viewer.example.org>",
        References:
          "<question-1@viewer.example.org> <earlier-answer@station.example.org> <question-2@viewer.example.org> <sent-1@station.example.org> <question-3@viewer.example.org>",
      },
    });
  });

  it("belongs to one station address", async () => {
    const { relay, answer, send, env } = setup();
    const token = await relay();
    const desk = "desk@reply.station.example.org";
    const list = JSON.parse(env.RELAY_ADDRESSES_JSON) as Record<string, object>;
    list["desk@station.example.org"] = { ...list[STATION] };
    env.RELAY_ADDRESSES_JSON = JSON.stringify(list);
    const raw = ANSWER.replace(`<${ANSWERS}>\nContent`, `<${desk}>\nContent`);
    expect((await answer(raw, token, { to: desk })).refusal).toMatch(/not sent to anyone/);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the form in which an answer comes back", () => {
  const ORIGINAL = "<question-1@viewer.example.org> <question-2@viewer.example.org>";
  const MARK = "<reply-relay.TOKEN@reply.station.example.org>";
  const OTHER_MARK = "<reply-relay.OTHER-MARK@reply.station.example.org>";
  const OWN = "<answer-1@mail.example.org>";
  const written = (references: string, inReplyTo: string, id = "next") =>
    fixture("gmail-answer")
      .replace(/^References: .*\n/m, references && `References: ${references}\n`)
      .replace(/^In-Reply-To: .*\n/m, inReplyTo && `In-Reply-To: ${inReplyTo}\n`)
      .replace("Message-ID: <answer-1@", `Message-ID: <${id}@`);
  const thread = {
    "In-Reply-To": "<question-2@viewer.example.org>",
    References: "<question-1@viewer.example.org> <earlier-answer@station.example.org> <question-2@viewer.example.org>",
  };

  /** A second person's copy, the first person's copy, and an answer to the first one without the mark. */
  async function conversation() {
    const context = setup();
    const { relay, answer, send, sentIds } = context;
    const otherMark = await relay(fixture("viewer-message").replaceAll("jose@", "mallory@"), {
      from: "mallory@viewer.example.org",
    });
    const token = await relay();
    const [otherCopy, copy] = sentIds;
    expect((await answer(written(copy, copy, "answer-1"), token)).refusal).toBeUndefined();
    expect(send.mock.calls[0][0]).toMatchObject({ to: VIEWER, headers: thread });
    send.mockClear();
    logs.length = 0;
    const fill = (value: string) =>
      value.replaceAll("OTHER-COPY", otherCopy).replaceAll("OTHER-MARK", otherMark).replaceAll("COPY", copy);
    return {
      ...context,
      reply: (references: string, inReplyTo: string) => answer(written(fill(references), fill(inReplyTo)), token),
    };
  }

  it("is accepted in the order that the Gmail app on a phone gives to References", async () => {
    const { relay, answer, send, sentIds } = setup();
    const token = await relay();
    const raw = fixture("gmail-app-answer");
    // Once with the ID that Cloudflare returned, and once with an ID that has no record.
    const known = raw.replaceAll("<relayed-copy@station.example.org>", sentIds[0]);
    expect((await answer(known, token)).refusal).toBeUndefined();
    expect((await answer(raw.replace("<app-answer@", "<second@"), token)).refusal).toBeUndefined();
    expect(send.mock.calls.map(([{ to, headers }]) => ({ to, headers }))).toEqual([
      { to: VIEWER, headers: thread },
      { to: VIEWER, headers: thread },
    ]);
  });

  it.each([
    ["the full list", `${ORIGINAL} ${MARK} COPY`, "COPY"],
    ["the mark dropped", `${ORIGINAL} COPY`, "COPY"],
    ["the mark dropped and no In-Reply-To", `${ORIGINAL} COPY`, ""],
    ["only the ID of the copy", "COPY", "COPY"],
    ["no References", "", "COPY"],
    ["the ID of the copy only in In-Reply-To", `${ORIGINAL} ${MARK}`, "COPY"],
    ["the mark and no In-Reply-To", `${ORIGINAL} ${MARK}`, ""],
    ["the list in reverse and no In-Reply-To", `COPY ${MARK} ${ORIGINAL}`, ""],
    ["an unrecorded parent and the mark first", `${MARK} <x@x.example.org> ${ORIGINAL}`, "<x@x.example.org>"],
    ["an own answer as the parent, with the list in reverse", `${OWN} COPY ${MARK} ${ORIGINAL}`, OWN],
    ["an own answer as the parent, with the mark", `${ORIGINAL} ${MARK} COPY ${OWN}`, OWN],
    ["an own answer as the parent, without the mark", `${ORIGINAL} COPY ${OWN}`, OWN],
    ["an own answer as the parent and no References", "", OWN],
  ])("is accepted with %s", async (_name, references, inReplyTo) => {
    const { reply, send } = await conversation();
    expect((await reply(references, inReplyTo)).refusal).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
    // The outside person gets the thread that they know, and no ID of the relay, the copy or the answer.
    expect(send.mock.calls[0][0]).toMatchObject({ to: VIEWER });
    expect(send.mock.calls[0][0].headers).toEqual(thread);
    expect(JSON.stringify(send.mock.calls[0][0])).not.toMatch(/reply-relay|aB3xK9mP|answer-1@/);
  });

  it.each([
    [
      "a refusal notice as the parent",
      `${ORIGINAL} ${MARK} COPY ${OWN} <notice@mx.example.org>`,
      "<notice@mx.example.org>",
      "references=6 mark=yes in-reply-to=yes record=yes",
    ],
    ["an unknown ID", "<x@x.example.org>", "<x@x.example.org>", "references=1 mark=no in-reply-to=yes record=no"],
    ["no IDs", "", "", "references=0 mark=no in-reply-to=no record=no"],
    [
      "a refusal notice as the last ID and no In-Reply-To",
      `${ORIGINAL} ${MARK} COPY <notice@mx.example.org>`,
      "",
      "references=5 mark=yes in-reply-to=no record=yes",
    ],
    [
      "two marks and an unknown parent",
      `${MARK} ${OTHER_MARK} <x@x.example.org>`,
      "<x@x.example.org>",
      "references=3 mark=yes in-reply-to=yes record=yes",
    ],
    ["two copies and no In-Reply-To", "COPY OTHER-COPY", "", "references=2 mark=no in-reply-to=no record=yes"],
  ])("is refused with %s, and the log shows the form", async (_name, references, inReplyTo, shape) => {
    const { reply, send } = await conversation();
    expect((await reply(references, inReplyTo)).refusal).toMatch(/not sent to anyone/);
    expect(send).not.toHaveBeenCalled();
    expect(logs).toEqual([
      `njpbs-reply-relay: path=answer result=no-thread detail=none ${shape}`,
      "njpbs-reply-relay: path=answer result=refused detail=no-thread",
    ]);
  });

  it("belongs to the message in In-Reply-To, also when References has the mark of another thread", async () => {
    const { reply, send } = await conversation();
    await reply(`${ORIGINAL} ${MARK}`, "OTHER-COPY");
    await reply(`${OTHER_MARK} OTHER-COPY`, OWN);
    expect(send.mock.calls.map(([{ to }]) => to)).toEqual(["mallory@viewer.example.org", VIEWER]);
  });

  it("is refused with the ID of a copy that another staff member received", async () => {
    const { relay, answer, send, sentIds, env } = setup();
    const token = await relay();
    const desk = "desk@reply.station.example.org";
    const colleague = "colleague@mail.example.org";
    env.RELAY_ADDRESSES_JSON = JSON.stringify({
      ...JSON.parse(env.RELAY_ADDRESSES_JSON),
      "desk@station.example.org": { name: "Colleague", email: colleague },
    });
    const raw = written("", sentIds[0])
      .replaceAll(STAFF, colleague)
      .replace(`<${ANSWERS}>\nContent`, `<${desk}>\nContent`);
    expect((await answer(raw, token, { from: colleague, to: desk })).refusal).toMatch(/not sent to anyone/);
    expect(send).not.toHaveBeenCalled();
  });

  it("is accepted when Cloudflare returns the ID without angle brackets, and the log has its hash", async () => {
    const { relay, answer, send } = setup();
    send.mockResolvedValueOnce({ messageId: "bare-id@reply.station.example.org" });
    const token = await relay();
    const id = "<bare-id@reply.station.example.org>";
    const hash = createHash("sha256").update(id).digest("hex").slice(0, 8);
    expect(logs).toEqual([`njpbs-reply-relay: path=incoming result=relayed detail=none copy=${hash}`]);
    expect((await answer(written("", id), token)).refusal).toBeUndefined();
    expect(send).toHaveBeenCalledOnce();
  });

  it.each([
    ["the ID cannot be stored", true, /copy-id-not-recorded/],
    ["Cloudflare returns no usable ID", false, /copy=none/],
  ])("needs the mark when %s, and the copy goes out once", async (_name, storeFails, logged) => {
    const { deliver, answer, newestToken, send, env } = setup();
    const { idFromName, get } = env.RELAY_STATE;
    if (!storeFails) send.mockResolvedValueOnce(undefined);
    env.RELAY_STATE = {
      idFromName,
      get: (id) => ({
        fetch: async (request) => {
          const { operation } = (await request.clone().json()) as { operation: string };
          const down = storeFails && operation === "store" && send.mock.calls.length > 0;
          return down ? new Response(null, { status: 500 }) : get(id).fetch(request);
        },
      }),
    };
    const { forward, refusal } = await deliver(fixture("viewer-message"));
    expect(refusal).toBeUndefined();
    expect(forward).not.toHaveBeenCalled();
    expect((await deliver(fixture("viewer-message"))).forward).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(logs.join("\n")).toMatch(logged);
    env.RELAY_STATE = { idFromName, get };
    expect((await answer(fixture("gmail-answer"), newestToken())).refusal).toBeUndefined();
  });
});

describe("a conversation with several answers", () => {
  const DESK = { station: "desk@station.example.org", answers: "desk@reply.station.example.org" };
  const COLLEAGUE = "colleague@mail.example.org";
  const ORDERS = {
    "Gmail on the web": (ids: string[]) => ids,
    // The app put the mark before the message IDs.
    "the Gmail app": (ids: string[]) =>
      [...ids].sort((a, b) => +b.includes("reply-relay.") - +a.includes("reply-relay.")),
  };
  type Mail = { id: string; subject: string; references: string[] };
  const replySubject = (subject: string) => (/^re:/i.test(subject) ? subject : `Re: ${subject}`);

  /** What a mail program writes when a person presses Reply below `parent`. */
  const reply = (parent: Mail, id: string, order = ORDERS["Gmail on the web"]): Mail => ({
    id,
    subject: replySubject(parent.subject),
    references: order([...parent.references, parent.id]),
  });
  const raw = (mail: Mail, parent: Mail | undefined, from: string, to: string, quoted = "") =>
    [
      `Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${from.split("@")[1]}`,
      "MIME-Version: 1.0",
      ...(parent ? [`References: ${mail.references.join(" ")}`, `In-Reply-To: ${parent.id}`] : []),
      `From: Person <${from}>`,
      `Message-ID: ${mail.id}`,
      `Subject: ${mail.subject}`,
      `To: ${to}`,
      'Content-Type: text/html; charset="UTF-8"',
      "",
      `<div dir="ltr">Text of ${mail.id.slice(1, 6)}</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Sun, ${to} wrote:<br></div><blockquote class="gmail_quote">${quoted}</blockquote></div>`,
    ].join("\n");

  function start(order: (ids: string[]) => string[]) {
    const context = setup();
    const { env, deliver, send, sentIds } = context;
    env.RELAY_ADDRESSES_JSON = JSON.stringify({
      ...JSON.parse(env.RELAY_ADDRESSES_JSON),
      [DESK.station]: { name: "Colleague", email: COLLEAGUE },
    });
    /** The message that the relay sent last, as it stands in the inbox that received it. */
    const received = (tag = "") => {
      const message = send.mock.calls.at(-1)![0];
      const references = message.headers.References.split(" ");
      return { message, mail: { id: sentIds.at(-1)!, subject: tag + message.subject, references } };
    };
    /** The outside person writes, and the copy arrives with the tag that a mail system adds. */
    const write = async (mail: Mail, parent?: Mail, to = STATION) => {
      const { forward, refusal } = await deliver(raw(mail, parent, VIEWER, to), { to });
      expect([refusal, forward.mock.calls.length]).toEqual([undefined, 0]);
      return received("[EXTERNAL] ").mail;
    };
    const respond = async (parent: Mail, id: string, { from = STAFF, to = ANSWERS } = {}) => {
      const mail = reply(parent, id, order);
      const quoted = `<div>[NJ PBS mail: from ${VIEWER} to ${STATION}.]</div>${from} ${to}`;
      expect((await deliver(raw(mail, parent, from, to, quoted), { from, to })).refusal).toBeUndefined();
      return { own: mail, ...received() };
    };
    return { ...context, write, respond };
  }

  /** Mail programs group by the message IDs and by the subject without one "Re:". */
  const expectInThread = ({ message, mail }: { message: OutgoingMessage; mail: Mail }, inbox: Mail[]) => {
    const ids = inbox.map(({ id }) => id);
    expect(message.to).toBe(VIEWER);
    expect(mail.subject).toBe(`Re: ${QUESTION.subject}`);
    expect(ids).toContain(message.headers["In-Reply-To"]);
    expect(ids).toEqual(expect.arrayContaining(mail.references));
    expect(JSON.stringify(message)).not.toMatch(/reply-relay\.|@mail\.example\.org|@reply\.station|NJ PBS mail/);
  };
  const QUESTION: Mail = { id: "<q1@viewer.example.org>", subject: "Schedule", references: [] };

  it.each(Object.entries(ORDERS))("stays one thread for the outside person with %s", async (_name, order) => {
    const { write, respond } = start(order);
    const inbox = [QUESTION];
    const firstCopy = await write(QUESTION);
    let last = await respond(firstCopy, "<s1@mail.example.org>");
    expectInThread(last, inbox);
    for (const round of [2, 3]) {
      inbox.push(last.mail);
      const back = reply(last.mail, `<q${round}@viewer.example.org>`);
      const copy = await write(back, last.mail);
      inbox.push(back);
      const previous = last.own;
      last = await respond(copy, `<s${round}@mail.example.org>`);
      expectInThread(last, inbox);
      expect(last.message.headers["In-Reply-To"]).toBe(back.id);
      // Reply can also stand below the own earlier answer, although a newer message arrived.
      expectInThread(await respond(previous, `<late${round}@mail.example.org>`), inbox);
    }
    // Two answers in a row, without a message in between.
    expectInThread(await respond(last.own, "<s4@mail.example.org>"), inbox);
  });

  it.each(Object.entries(ORDERS))("takes a second staff member in with %s", async (_name, order) => {
    const { write, respond } = start(order);
    const colleague = { from: COLLEAGUE, to: DESK.answers };
    // The question goes to both station addresses.
    const copy = await write(QUESTION);
    const colleagueCopy = await write(QUESTION, undefined, DESK.station);
    const first = await respond(copy, "<s1@mail.example.org>");
    const second = await respond(colleagueCopy, "<c1@mail.example.org>", colleague);
    const inbox = [QUESTION, first.mail, second.mail];
    expectInThread(first, inbox);
    expectInThread(second, inbox);
    expect([first, second].map(({ message }) => message.from.email)).toEqual([STATION, DESK.station]);
    // The outside person answers the first staff member and adds the second address.
    const back = reply(first.mail, "<q2@viewer.example.org>");
    await write(back, first.mail);
    const nextCopy = await write(back, first.mail, DESK.station);
    const next = await respond(nextCopy, "<c2@mail.example.org>", colleague);
    expectInThread(next, [...inbox, back]);
    expect(next.message.headers["In-Reply-To"]).toBe(back.id);
  });

  /** Everything that a staff inbox and the outside person got, in a conversation with names for its IDs. */
  function table(order = ORDERS["Gmail on the web"]) {
    const context = start(order);
    const { send, respond, write } = context;
    const names = new Map([[QUESTION.id, "Q"]]);
    const name = (id: string) => {
      const mark = /^<reply-relay\./.test(id);
      if (!names.has(id))
        names.set(id, mark ? `mark${[...names.values()].filter((n) => /^mark/.test(n)).length + 1}` : id);
      return names.get(id)!;
    };
    const shown = ({ headers }: OutgoingMessage) =>
      `${name(headers["In-Reply-To"])} | ${headers.References.split(" ").map(name).join(" ")}`;
    const newest = () => shown(send.mock.calls.at(-1)![0]);
    return {
      ...context,
      name,
      newest,
      /** The outside person writes. The copy gets the name `copy`. */
      ask: async (label: string, copy: string, parent?: Mail, references?: string[]) => {
        const mail = parent ? reply(parent, `<${label}@viewer.example.org>`) : QUESTION;
        if (references) mail.references = references;
        names.set(mail.id, label);
        const received = await write(mail, parent);
        names.set(received.id, copy);
        received.references.forEach(name);
        return { mail, copy: received };
      },
      /** The staff member answers. The answer has the name `label`, and `sent` at the outside person. */
      tell: async (label: string, sent: string, parent: Mail) => {
        const result = await respond(parent, `<${label}@mail.example.org>`);
        names.set(result.own.id, label);
        names.set(result.mail.id, sent);
        return result;
      },
    };
  }

  it("shows each side a parent that its inbox holds", async () => {
    const { ask, tell, newest } = table();
    const first = await ask("Q", "A1");
    expect(newest()).toBe("Q | Q mark1");
    const answer1 = await tell("S1", "R1", first.copy);
    expect(newest()).toBe("Q | Q");

    // Below the answer, as a usual mail program writes it.
    const next = await ask("F1", "A2", answer1.mail);
    expect(next.copy.subject).toBe("[EXTERNAL] Re: Schedule");
    expect(newest()).toBe("S1 | Q A1 S1 R1 F1 mark2");
    // A second follow-up in a row, and a third one below the answer itself.
    const more = await ask("F2", "A3", next.mail);
    expect(newest()).toBe("A2 | Q A1 S1 R1 F1 A2 F2 mark3");
    await ask("F3", "A4", answer1.mail);
    expect(newest()).toBe("A3 | Q A1 S1 R1 F1 A2 F2 A3 F3 mark4");

    const answer2 = await tell("S2", "R2", more.copy);
    expect(newest()).toBe("F2 | Q R1 F1 F2");
    await ask("F4", "A5", answer2.mail);
    expect(newest()).toBe("S2 | Q A1 S1 R1 F1 A2 F2 A3 S2 R2 F4 mark5");
  });

  it("finds the conversation when the outside person names only the answer", async () => {
    const { ask, tell, newest } = table();
    const answer1 = await tell("S1", "R1", (await ask("Q", "A1")).copy);
    const next = await ask("F1", "A2", answer1.mail, [answer1.mail.id]);
    expect(newest()).toBe("S1 | Q A1 S1 R1 F1 mark2");
    await tell("S2", "R2", next.copy);
    expect(newest()).toBe("F1 | R1 F1");
  });

  it("names the answer that staff wrote below their own answer", async () => {
    const { ask, tell, newest } = table();
    const answer1 = await tell("S1", "R1", (await ask("Q", "A1")).copy);
    const answer2 = await tell("S2", "R2", answer1.own);
    await ask("F1", "A2", answer2.mail);
    expect(newest()).toBe("S2 | Q A1 S1 S2 R2 F1 mark2");
  });

  it.each<[string, { from?: string; to?: string; replyTo?: string }]>([
    ["another outside address", { from: "mallory@viewer.example.org" }],
    ["another station address", { to: DESK.station }],
    ["another Reply-To address", { replyTo: "other@viewer.example.org" }],
  ])(
    "starts a new conversation for a copied ID from %s",
    async (_name, { from = VIEWER, to = STATION, replyTo = "" }) => {
      const { ask, tell, newest, deliver, name } = table();
      const answer1 = await tell("S1", "R1", (await ask("Q", "A1")).copy);
      const copied = reply(answer1.mail, "<x@viewer.example.org>");
      const text = raw(copied, answer1.mail, from, to);
      await deliver(replyTo ? text.replace("Subject:", `Reply-To: ${replyTo}\nSubject:`) : text, { from, to });
      name(copied.id);
      expect(newest()).toBe("R1 | Q R1 <x@viewer.example.org> mark2");
    },
  );

  it("starts a new conversation for the successor of a staff member", async () => {
    const { ask, tell, newest, env } = table();
    const answer1 = await tell("S1", "R1", (await ask("Q", "A1")).copy);
    env.RELAY_ADDRESSES_JSON = JSON.stringify({ [STATION]: { name: "Successor", email: "new@mail.example.org" } });
    await ask("F1", "A2", answer1.mail);
    expect(newest()).toBe("R1 | Q R1 F1 mark2");
  });

  it("reads at most ten records for the IDs that a sender wrote", async () => {
    const { ask, env, newest } = table();
    const { idFromName, get } = env.RELAY_STATE;
    let reads = 0;
    env.RELAY_STATE = {
      idFromName,
      get: (id) => ({
        fetch: async (request) => {
          if (((await request.clone().json()) as { operation: string }).operation === "read") reads += 1;
          return get(id).fetch(request);
        },
      }),
    };
    const many = Array.from({ length: 60 }, (_, index) => `<n${index}@viewer.example.org>`);
    await ask("F1", "A1", { ...QUESTION, id: many.at(-1)! }, many);
    expect(newest()).toMatch(/mark1$/);
    expect(reads).toBe(10);
  });

  it.each(Object.entries(ORDERS))("keeps a long thread in the header limit with %s", async (_name, order) => {
    const { ask, tell, newest, send } = table(order);
    let last = await tell("S0", "R0", (await ask("Q", "A0")).copy);
    for (let round = 1; round <= 30; round += 1) {
      const { mail, copy } = await ask(`F${round}`, `A${round}`, last.mail);
      const { References } = send.mock.calls.at(-1)![0].headers;
      expect(References.length).toBeLessThanOrEqual(2_000);
      expect(newest()).toMatch(
        new RegExp(`^S${round - 1} \\| Q .*A${round - 1} S${round - 1} R${round - 1} F${round} mark${round + 1}$`),
      );
      last = await tell(`S${round}`, `R${round}`, copy);
      const answer = send.mock.calls.at(-1)![0];
      expect(answer.headers["In-Reply-To"]).toBe(mail.id);
      expect(answer.headers.References.length).toBeLessThanOrEqual(2_000);
      expect(newest()).not.toMatch(/\b(A|S)\d|mark/);
    }
  });

  it("keeps the parent when the newer IDs fill the header", async () => {
    const { ask, tell, newest, send } = table();
    const answer1 = await tell("S1", "R1", (await ask("Q", "A1")).copy);
    const long = Array.from({ length: 4 }, (_, index) => `<${index}${"n".repeat(440)}@viewer.example.org>`);
    await ask("F1", "A2", { ...answer1.mail, id: long.at(-1)! }, [answer1.mail.id, ...long]);
    expect(newest()).toMatch(/^S1 \| Q S1 .* F1 mark2$/);
    expect(send.mock.calls.at(-1)![0].headers.References.length).toBeLessThanOrEqual(2_000);
  });

  const REVERSED = (ids: string[]) => [...ids].reverse();
  it.each(
    Object.entries({ ...ORDERS, "the reverse order": REVERSED }).flatMap(([name, order]) =>
      (["recorded", "unrecorded", "absent"] as const).map((parent) => [name, parent, order] as const),
    ),
  )("accepts an answer to a follow-up with two marks in %s, parent %s", async (_name, parent, order) => {
    const { ask, tell, newest, deliver, send } = table();
    const first = await ask("Q", "A1");
    const answer1 = await tell("S1", "R1", first.copy);
    const next = await ask("F1", "A2", answer1.mail);
    // A mail program can join the lists of both copies.
    const mark1 = first.copy.references.at(-1)!;
    const id = parent === "unrecorded" ? "<rewritten@mx.example.org>" : next.copy.id;
    const mail = { ...reply({ ...next.copy, id }, "<S2@mail.example.org>") };
    mail.references = order([mark1, ...mail.references]);
    const text = raw(mail, { ...next.copy, id }, STAFF, ANSWERS);
    const sent = send.mock.calls.length;
    const { refusal } = await deliver(parent === "absent" ? text.replace(/^In-Reply-To: .*\n/m, "") : text, {
      from: STAFF,
      to: ANSWERS,
    });
    expect(refusal).toBeUndefined();
    expect(send.mock.calls).toHaveLength(sent + 1);
    expect(send.mock.calls.at(-1)![0].to).toBe(VIEWER);
    expect(newest()).toBe("F1 | Q R1 F1");
  });

  it("sends the answer once when its ID cannot be stored", async () => {
    const { ask, tell, newest, env, send } = table();
    const { copy } = await ask("Q", "A1");
    const { idFromName, get } = env.RELAY_STATE;
    env.RELAY_STATE = {
      idFromName,
      get: (id) => ({
        fetch: async (request) => {
          const { operation } = (await request.clone().json()) as { operation: string };
          const down = operation === "store" && send.mock.calls.length > 1;
          return down ? new Response(null, { status: 500 }) : get(id).fetch(request);
        },
      }),
    };
    const answer1 = await tell("S1", "R1", copy);
    expect(send).toHaveBeenCalledTimes(2);
    expect(logs.join("\n")).toMatch(/path=answer result=answer-id-not-recorded/);
    env.RELAY_STATE = { idFromName, get };
    await ask("F1", "A2", answer1.mail);
    expect(newest()).toBe("R1 | Q R1 F1 mark2");
  });
});

describe("the two addresses of a person", () => {
  it("make a message from staff to the station address new mail, also with the headers of an answer", async () => {
    const { relay, answer, send } = setup();
    const raw = fixture("gmail-answer").replace(`<${ANSWERS}>\nContent`, `<${STATION}>\nContent`);
    await answer(raw, await relay(), { to: STATION });
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({ to: STAFF, from: { email: ANSWERS } });
  });

  it("refuse new mail from outside to the answer address", async () => {
    const { deliver, send } = setup();
    const { refusal, forward } = await deliver(fixture("viewer-message"), { to: ANSWERS });
    expect(refusal).toMatch(/only takes answers.*use its public address/);
    expect(forward).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each<[string, string | undefined, string[]]>([
    ["no answer domain", undefined, [STATION]],
    ["a station address on the answer domain", "station.example.org", [STATION]],
    ["one name on two station domains", "reply.station.example.org", [STATION, "news@other.example.org"]],
    ["a station address with a tag", "reply.station.example.org", ["news+tag@station.example.org"]],
  ])("ask for a retry when the settings have %s", async (_name, domain, stations) => {
    const { deliver, env, send } = setup();
    env.RELAY_ANSWER_DOMAIN = domain as string;
    env.RELAY_ADDRESSES_JSON = JSON.stringify(
      Object.fromEntries(stations.map((station) => [station, { name: "Staff Name", email: STAFF }])),
    );
    await expect(deliver(fixture("viewer-message"))).rejects.toThrow("invalid relay address list");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the subject of an answer", () => {
  it.each([
    ["Re: [EXTERNAL] Test", "Re: Test"],
    ["[EXTERNAL] Re: Test", "Re: Test"],
    ["Re: [External]: RE: [EXTERNAL] Test [2 of 3]", "RE: Test [2 of 3]"],
    ["Re: [EXTERNAL] [EXTERNAL] Re: Test", "Re: Test"],
    ["Re: [EXTERNAL] Fwd: Test", "Re: Fwd: Test"],
    // A pattern that backtracks does not finish this one.
    [`Re: ${"[EXTERNAL] ".repeat(80)}Test`, "Re: Test"],
    ["Re: Re: Test", "Re: Re: Test"],
    ["Re: [Schedule] Test", "Re: [Schedule] Test"],
    ["Re: What does [EXTERNAL] mean?", "Re: What does [EXTERNAL] mean?"],
    ["[EXTERNAL]", "(no subject)"],
  ])("turns the subject %j into %j", async (subject, expected) => {
    const { relay, answer, send } = setup();
    await answer(fixture("gmail-answer").replace(/^Subject: .*$/m, `Subject: ${subject}`), await relay());
    expect(send.mock.calls[0][0].subject).toBe(expected);
  });
});

describe("the signature of an answer", () => {
  const LOGO = '<img src="cid:ii_logo1" alt="Other Organization">';
  const INNER = `<div dir="ltr"><b>Private Nickname</b><br>Other Organization<br>${LOGO}<a href="https://other.example.org/">Website</a></div>`;
  const WEB = `<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">${INNER}</div>`;
  const PREFIX = '<span class="gmail_signature_prefix">-- </span><br>';
  const QUOTED = `<div class="gmail_attr" dir="ltr">On Sun, Viewer wrote:<br></div><blockquote class="gmail_quote" style="margin:0"><p>When does it start?</p><div class="m_-12gmail_signature" data-smartmail="gmail_signature">Viewer Signature</div><div data-smartmail="gmail_signature">Viewer Phone</div></blockquote>`;
  const QUOTE = `<br><div class="gmail_quote gmail_quote_container">${QUOTED}</div>`;
  const TYPED = '<div dir="ltr"><div>At 8.</div><div><br></div><div>Regards &amp; thanks</div>';
  const STATION_SIGNATURE = "<div>Staff Name<br>NJ PBS</div>";

  const sendHtml = async (html: string, { title, logo = false }: { title?: string; logo?: boolean } = {}) => {
    const { relay, answer, send, env } = setup();
    env.RELAY_ADDRESSES_JSON = JSON.stringify({
      [STATION]: { name: "Staff Name", title, email: STAFF },
    });
    const file = (id: string) =>
      `--mix\nContent-Type: image/png; name="${id}.png"\nContent-Disposition: inline; filename="${id}.png"\nContent-ID: <${id}>\nContent-Transfer-Encoding: base64\n\niVBORw0KGgo=\n`;
    const head = fixture("gmail-answer").split(/\nContent-Type: multipart/)[0];
    const raw = `${head}
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset="UTF-8"

Text part as Gmail wrote it
--alt
Content-Type: text/html; charset="UTF-8"

${html}
--alt--
${logo ? file("ii_logo1") + file("ii_photo") : ""}--mix--
`;
    expect((await answer(raw, await relay())).refusal).toBeUndefined();
    return send.mock.calls[0][0];
  };

  it.each([
    ["Gmail on the web, above the quote", `${TYPED}<br clear="all"><div><br></div>${PREFIX}${WEB}</div>${QUOTE}`],
    ["Gmail on the web, below the quote", `${TYPED}</div>${QUOTE}<br clear="all"><br>${PREFIX}${WEB}`],
    [
      "Gmail on the web, after an answer between quoted lines",
      `${TYPED}</div><div class="gmail_quote">${QUOTED}<div><br clear="all"></div>${PREFIX}${WEB}</div>`,
    ],
    ["Gmail on Android", `${TYPED}</div><br><div data-smartmail="gmail_signature" dir="auto">${INNER}</div>${QUOTE}`],
    ["Gmail on iOS", `${TYPED}</div><div><br></div><div dir="ltr" class="gmail_signature">${INNER}</div>${QUOTE}`],
  ])("is replaced in the form of %s", async (_name, html) => {
    const sent = await sendHtml(html);
    for (const part of [sent.html, sent.text]) {
      expect(part).not.toMatch(/Private Nickname|Other Organization|other\.example|Website|-- /);
      expect(part).toMatch(/At 8\./);
      expect(part).toMatch(/When does it start\?/);
      expect(part).toContain("Viewer Signature");
      expect(part).toContain("Viewer Phone");
    }
    expect(sent.html!.split(STATION_SIGNATURE)).toHaveLength(2);
    expect(sent.text).toContain("At 8.\n\nRegards & thanks\n");
    expect(sent.text!.split("Staff Name\nNJ PBS")).toHaveLength(2);
    expect(sent.text).toMatch(/^> When does it start\?$/m);
  });

  it("has the title of the person on its own line", async () => {
    const sent = await sendHtml(`${TYPED}${WEB}</div>`, { title: "Editor <News>" });
    expect(sent.html).toContain("<div>Staff Name<br>Editor &lt;News&gt;<br>NJ PBS</div>");
    expect(sent.text).toBe("At 8.\n\nRegards & thanks\nStaff Name\nEditor <News>\nNJ PBS");
  });

  it("takes its logo away and keeps other pictures", async () => {
    const files = async (html: string) =>
      (await sendHtml(html, { logo: true })).attachments.map(({ contentId }) => contentId);
    expect(await files(`${TYPED}<img src="cid:ii_photo">${WEB}</div>`)).toEqual(["ii_photo"]);
    // The same picture also stands in the answer.
    expect(await files(`${TYPED}${LOGO}${WEB}</div>`)).toEqual(["ii_logo1", "ii_photo"]);
    expect(await files(`<table background="cid:ii_logo1"></table>${WEB}`)).toContain("ii_logo1");
    expect(await files(`<p style="background:url(cid:ii_logo1)">At 8.</p>${WEB}`)).toContain("ii_logo1");
  });

  it("is replaced in deeply nested HTML", async () => {
    const depth = 2_500;
    const sent = await sendHtml(`${"<div>".repeat(depth)}At 8.${WEB}${"</div>".repeat(depth)}`);
    expect(sent.text).toBe("At 8.\nStaff Name\nNJ PBS");
  });

  it.each([
    ["a signature that Gmail did not mark", `${TYPED}<div>-- <br>Typed Name<br>Typed Organization</div></div>${QUOTE}`],
    ["a signature in quoted mail only", `${TYPED}</div>${QUOTE}`],
    [
      "a signature in a forwarded message",
      `${TYPED}</div><div class="gmail_quote">---------- Forwarded message ---------<br>${WEB}</div>`,
    ],
    [
      "a signature in a forwarded message with a quote",
      `${TYPED}</div><div class="gmail_quote">---------- Forwarded message ---------<br>${WEB}<blockquote>Old</blockquote></div>`,
    ],
    [
      "a signature below a quote in a forwarded message",
      `<div class="gmail_quote"><div class="gmail_attr">Forwarded message<br>From: <strong class="gmail_sendername">Viewer</strong></div><blockquote>Old</blockquote>${WEB}</div>`,
    ],
    ["a marked block that holds quoted mail", `<div class="gmail_signature">At 8.${QUOTE}</div>`],
  ])("leaves %s and the text part as they are", async (_name, html) => {
    const sent = await sendHtml(html);
    expect(sent.text!.trim()).toBe("Text part as Gmail wrote it");
    expect(sent.html).toContain(html);
  });

  it("keeps lists, links, tables and line breaks in the text part", async () => {
    const sent = await sendHtml(
      `<p>First</p><p>Second<br>line</p><ul><li>One</li><li>Two</li></ul><table><tr><td>A</td><td>B</td></tr></table><a href="https://example.org/a">Page</a> and <a href="https://example.org/b">https://example.org/b</a>${WEB}`,
    );
    expect(sent.text).toBe(
      "First\n\nSecond\nline\n\n- One\n- Two\nA B\nPage <https://example.org/a> and https://example.org/b\nStaff Name\nNJ PBS",
    );
  });
});
