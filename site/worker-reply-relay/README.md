# Reply relay Worker

Staff answer mail to a station address with a normal Reply, and the answer leaves
from the station address. Staff need no mailbox grant, app password or "Send mail
as" setup. This is a test version. It is separate from the
[fan-out Worker](../worker-fanout/README.md) and serves one person for each address.

## What happens to a message

1. Mail to a station address reaches the Worker. The staff member gets a new
   message From "Sender name via NJ PBS" with the station address, and Reply-To
   `reply+<token>`. One line on top shows the sender's address. Subject, text,
   HTML, attachments and threading stay.
2. The staff member presses Reply. The Worker checks the answer, removes the top
   line, puts the station address wherever the private address stands, cleans the
   subject and signature as described below, and sends the answer to the original
   sender under the configured name.

An answer goes to the sender's Reply-To address when the message has exactly one,
as in any mail program. The top line then shows that address too.

The Worker forwards these messages unchanged: automatic mail, bounces, newsletters and mailing
lists, messages over 20 MB, HTML over 2 MB, a From field without exactly one plain
address, and every message that the relay fails to send. If forwarding fails too,
the sending server gets a temporary error and tries again.

## What changes in an answer

Removed:

- The tag `[EXTERNAL]` at the start of the subject, also after `Re:` or `Fwd:`.
  Other brackets and the same word later in the subject stay.
- The signature that Gmail adds. Only a block that Gmail marked in the HTML part
  is removed (`class="gmail_signature"` or `data-smartmail="gmail_signature"`),
  with its `gmail_signature_prefix` dashes and the attached pictures that only this
  block shows. A signature without a mark stays, and so do signatures in quoted or
  forwarded mail and a marked block that holds quoted mail. Words that a person
  types inside the marked block go away with it, because the mark covers them.

Added in place of a removed signature: the person's name from the address list, the
optional `title` on its own line, and `NJ PBS`. The text part is then made from the
cleaned HTML. Without a removed signature nothing is added, and the text part keeps
its form.

## A message that is delivered twice

A mail server can deliver a message again when it missed the first confirmation. The
Worker records each incoming message and each answer, and accepts the repeat without
a second copy. While the first delivery is still being sent, the repeat gets a
temporary error. An incoming message counts as the same when the station address,
Message-ID, Date, From, Reply-To, Subject, text and files are equal.

A second copy is still possible in these cases:

- The repeat arrives more than 24 hours after the first delivery.
- The Worker stops after sending and before it records the result, or the record
  cannot be written. Repeats get a temporary error for 24 hours, and a later one is
  sent. If the Worker stopped before sending, this repeat is the first copy.
- The incoming message is over 20 MB or cannot be read. Its content is not known, so it
  is forwarded each time.
- The store does not answer when an incoming message arrives. The message is
  forwarded without a record, because a second copy is better than a lost message.
- Cloudflare reports an error for a message that it did send. The incoming message
  is then also forwarded, and an answer is sent again after a temporary error.

## When an answer is accepted

All of these must be true:

- The token is known, not altered and less than 90 days old.
- The person in the token is still the configured person for that address.
- The envelope sender and the only From address are that person.
- The first `Authentication-Results` field is Cloudflare's and has `dmarc=pass`.
  The domain of the staff inbox must therefore publish a DMARC record.
- The token address is the only recipient in To, Cc and Bcc.
- The message is not automatic and did not pass through the relay before.
- The person sent fewer than 100 answers in the last 24 hours. A person who
  answers by hand stays far below that. A stolen inbox can reach at most 100
  people a day, and only people who wrote to the station.

Every other answer is refused in the SMTP session with a reason, so the staff
member's mail service reports it. A temporary fault asks that service to retry.

## No help from an IT department

Nobody needs a setting in the staff member's mail system. If that system causes a
problem (no DMARC record, a strict spam filter, blocked files, a rewritten sender),
configure a different inbox for that person.

## Token and storage

An address has at most 64 characters before the @. After `reply+` and the
encryption overhead, 7 bytes remain, so an email address does not fit. The token
is 160 random bits. The `RELAY_STATE` Durable Object keeps the original sender,
the station address and the staff address, encrypted with AES-GCM and bound to the
token, and deletes them after 90 days. It is a Durable Object and not KV because
the daily cap needs exact counts and a new token must be readable at once.

Object names are hashes. The count of a person holds hashes of their answers for
at most 48 hours. The record of an incoming message holds one hash for 24 hours. Logs hold the
path, the result and an error code only. Keep invocation logs disabled.

To change the key, add a new entry to `keys` and set `current` to it. Remove the
old entry after 90 days, or at once to stop every older token.

## Limits

- Staff see the time of the relayed copy, not the original Date, and do not see
  other people in To or Cc.
- A bounce that arrives after Cloudflare accepted an answer does not reach the staff
  member. It is visible in the Email Sending log.
- The text of an answer is cleaned, but the content of attached files is not.
- A digital signature on the original message does not survive.
- Spam that reaches a station address is sent on from the station domain, which
  can harm the reputation of the domain.

## Settings

| Name | Kind | Value |
| --- | --- | --- |
| `RELAY_ADDRESSES_JSON` | Secret | `{"station@example.org":{"name":"Staff name","title":"Optional title","email":"person@example.org"}}` |
| `RELAY_KEYS_JSON` | Secret | `{"current":"k1","keys":{"k1":"<32 random bytes in base64>"}}` |
| `RELAY_REPLY_ADDRESS` | Variable | The address that receives `reply+<token>` |
| `EMAIL` | Send binding | `allowed_sender_addresses` lists each configured station address |

The zone also needs:

- The sending domain set up in Email Sending, on a Workers Paid plan.
- Each staff inbox as a verified destination address. Forwarding needs it, and
  mail to verified addresses is free and outside the daily sending limit.
- Subaddressing turned on in Email Routing. It applies to the whole domain:
  `name+tag@` then follows the rule for `name@`.
- One routing rule for the station address and one for the reply address, both to
  this Worker.

A day with 100 relayed messages and 50 answers uses 50 paid sends, about 1,100 in a
month with 22 working days. The plan includes 3,000 a month, then $0.35 for each 1,000.
New accounts start with a low daily sending limit that Cloudflare raises over time.
[Limits](https://developers.cloudflare.com/email-service/platform/limits/) and
[prices](https://developers.cloudflare.com/email-service/platform/pricing/).

## Verify

From the repository root, with the root and site dependencies installed:

```sh
cd site
npm test -- tests/reply-relay.test.ts
npx --no-install wrangler deploy --dry-run --config worker-reply-relay/wrangler.toml
```

The tests use made-up messages and a fake send function. They send no email and do
not prove delivery, or how Cloudflare writes the final message. A deployment needs
separate authorization.
