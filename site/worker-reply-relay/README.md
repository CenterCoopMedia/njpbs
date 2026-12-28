# Reply relay Worker

Staff answer mail to a station address with a normal Reply, and the answer leaves
from the station address. Staff need no mailbox grant, app password or "Send mail
as" setup. This is a test version. It is separate from the
[fan-out Worker](../worker-fanout/README.md) and serves one person for each address.

## What happens to a message

Each person has two addresses with the same name, for example `station@example.org` and
`station@reply.example.org`. The second one is the answer address. Outside people see
only the first.

1. Mail to the station address reaches the Worker. The staff member gets a new
   message From "Sender name via NJ PBS" with the answer address. One line on top
   shows the sender's address. Subject, text, HTML, attachments and threading stay.
2. The staff member presses Reply, and the answer goes to the answer address. The
   Worker finds the outside person, checks the answer, removes the top line, puts
   the station address wherever the private address or the answer address stands,
   cleans the subject and signature as described below, and sends the answer to the
   outside person from the station address under the configured name.

The address tells the two directions apart.

## Why the answer addresses have their own subdomain

The Worker makes each answer address from the name of the station address and one setting,
`RELAY_ANSWER_DOMAIN`. That subdomain must have no other mail.

- Cloudflare delivers mail for an address by one literal routing rule, and a catch-all rule
  exists only for the main domain of a zone. If the subdomain also had normal addresses, one
  name could need two rules: one that forwards to a person and one for this Worker. The answers
  would then go to that person. On a subdomain with answer addresses only, no name has a
  second use.
- When staff mark a relayed copy as spam, the complaint counts against this subdomain. The
  station domain and other sending subdomains keep their own reputation.
- The Worker refuses a list in which two people would get the same answer address, or in which
  a station address is on the answer domain. It cannot see the routing rules of the zone.

An answer goes to the sender's Reply-To address when the message has exactly one,
as in any mail program. The top line then shows that address too.

The Worker forwards these messages unchanged, as a routing rule without this Worker
does: mail without a proven sender, automatic mail, bounces, newsletters and mailing
lists, messages over 20 MB, HTML over 2 MB, a From field without exactly one plain
address, a Reply-To of a configured address, and every message that the relay
fails to send. If Cloudflare refuses to forward, the Worker does not accept the
message: the sending server gets an error, tries again, and reports to the sender when
it gives up. An answer to a forwarded message leaves from the staff member's own inbox.

## Which senders are proven

A relayed copy carries a signature of the station's subdomain, so forged mail must not
become one. The first `Authentication-Results` field must be Cloudflare's and must have one of
these:

- `dmarc=pass`.
- No DMARC policy for the domain (`dmarc=none` or no DMARC result), and an SPF or DKIM
  pass for the domain in From, a parent of it or a subdomain. A pass for another
  domain does not count, because every sender can get one for a domain of their own.

## How an answer finds the outside person

Two message IDs of a copy lead to its record, and staff see neither of them:

- The Message-ID of the copy. Cloudflare writes it and `send()` returns it. An answer names
  it in `In-Reply-To`.
- The mark, `<reply-relay.` and 160 random bits. The relay adds it to `References`, and mail
  programs repeat that list in an answer.

Each record is stored under a hash of the station address, the staff address and one ID. It
holds the outside person's address, the mark, the message IDs that the outside person knows, and
the list of the conversation in the staff inbox that the next section describes.
Both IDs are new for each copy. The ID that a sender chose is not used, because a second
sender can repeat it.

No rule depends on the order of `References`. The Gmail app on a phone can put the mark first,
before the original message.

1. The record of the ID in `In-Reply-To` decides. The ID names the copy or an earlier answer
   of the staff member. `References` can be missing.
2. If that ID has no record, the mark decides. With several marks, one record must name all the
   others, so all belong to one conversation, and that newest record decides. Every other ID in
   `References` must be in this record. An unknown one belongs to a later message, for example a
   notice of a mail server.
3. Without `In-Reply-To`, any ID in `References` that has a record decides. The rules for several
   records and unknown IDs are the same.

In every other case nothing is sent and the staff member gets the reason. The outside
person gets the thread from the record and not from the answer, so neither the mark nor
the ID of the copy reaches them.

The Cloudflare documentation says that `send()` returns
[the message ID of the sent email](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/)
and shows it with angle brackets for the REST API only. The Worker accepts both forms. The ID
is known only after the copy has left. If it cannot be stored, the copy is not sent
again, and an answer to it needs the mark.

Mail to the answer address is never new mail. Mail from anyone but the staff member is
refused with a reason that names the public address. Forwarding it would hide a mistake:
a staff member who answers from another inbox would think that the answer was sent.
Mail from the staff member to the station address is new mail, as from anyone else.

## How a follow-up stays in the conversation

The outside person answers below the message that the relay sent. The staff inbox does not hold
that message: it holds the relayed copies and the staff member's own answers. A mail program shows a
new copy in the same conversation only when the copy names one of those.

1. After an answer was sent, the relay stores a record under the station address, the staff address,
   the outside address and the ID that `send()` returned.
2. A message from outside that names this ID in `In-Reply-To` or `References` continues the
   conversation. `References` of its copy then also has the earlier copies and the staff member's
   answers, oldest first with the new mark last. `In-Reply-To` has the newest of them.
3. The relay stores the new copy under the same ID too, so a second message below the same answer
   follows the first one.

An ID proves nothing about a sender. The record is found only with the proven From address of the
person who got the answer, at the same station address and for the same staff member. It
changes only the thread headers of the copy to staff. Everything else about the message is handled
as for a new one. The outside person never gets these IDs.

A copy starts a new conversation in the staff inbox when the message:

- names no answer of the relay, for example a second message that is sent before staff answered,
  or one that names only the sender's own previous message
- has a Reply-To address that differs from From
- names the answer only behind ten newer IDs, because the relay reads at most ten records for the
  IDs that a sender wrote

A thread header has at most 2,000 characters. A longer list loses its older IDs after the first one,
and the ID in `In-Reply-To` stays.

## What changes in an answer

Removed:

- The tag `[EXTERNAL]` at the start of the subject, also after `Re:` or `Fwd:`. In
  `Re: [EXTERNAL] Re: Test` the first `Re:` goes too. A mail program added it because the tag hid
  the other one, and mail programs can start a new thread when the subject changes.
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

- The answer names a message with a stored record that is less than 90 days old.
- The envelope sender and the only From address are the configured person for that
  station address. A new person cannot use the records of the previous one.
- The first `Authentication-Results` field is Cloudflare's and has `dmarc=pass`.
  The domain of the staff inbox must therefore publish a DMARC record.
- The answer address is the only recipient in To, Cc and Bcc.
- The message is not automatic and did not pass through the relay before.
- The person sent fewer than 100 answers in the last 24 hours. A person who
  answers by hand stays far below that. A stolen inbox can reach at most 100
  people a day, and only people who wrote to the station.

A message ID alone never gives permission. Every other answer is refused in the SMTP
session with a reason, so the staff member's mail service reports it. A temporary fault
asks that service to retry.

## No help from an IT department

Nobody needs a setting in the staff member's mail system. If that system causes a
problem (no DMARC record, a strict spam filter, blocked files, a rewritten sender),
configure a different inbox for that person.

## Storage

The `RELAY_STATE` Durable Object keeps the address of the outside person and the message IDs
of the thread, encrypted with AES-GCM and bound to the hash that names the record, and
deletes them 90 days after the last write. Only a follow-up below the same answer writes a
record again.
It is a Durable Object and not KV because the daily cap needs exact counts and a new
record must be readable at once.

Object names are hashes. The count of a person holds hashes of their answers for
at most 48 hours. The record of an incoming message holds one hash for 24 hours. Logs hold the
path, the result, an error code and these two facts only. Keep invocation logs disabled.

- `copy=` on a relayed message: the first 8 characters of the SHA-256 of the copy's Message-ID
  with its angle brackets. Compare it with a copy that arrived:
  `printf %s '<id>' | sha256sum | cut -c1-8`. `none` means that Cloudflare returned no usable ID.
- The form of an answer without a thread: the number of IDs in `References`, and yes or no
  for a mark, an `In-Reply-To` and a stored record. `record=yes` means that a record exists,
  but the answer has IDs of two conversations or an unknown ID.

To change the key, add a new entry to `keys` and set `current` to it. Remove the
old entry after 90 days, or at once to stop answers to all older messages.

## Limits

- Staff see the time of the relayed copy, not the original Date, and do not see
  other people in To or Cc.
- A bounce that arrives after Cloudflare accepted an answer does not reach the staff
  member. It is visible in the Email Sending log.
- The text of an answer is cleaned, but the content of attached files is not.
- A digital signature on the original message does not survive.
- Spam from a sender with a valid domain is sent on from the subdomain, which
  can harm the reputation of the subdomain.
- An answer that brings back neither the mark nor an ID with a record is refused.

## Settings

| Name | Kind | Value |
| --- | --- | --- |
| `RELAY_ADDRESSES_JSON` | Secret | `{"station@example.org":{"name":"Staff name","title":"Optional title","email":"person@example.org"}}` |
| `RELAY_KEYS_JSON` | Secret | `{"current":"k1","keys":{"k1":"<32 random bytes in base64>"}}` |
| `RELAY_ANSWER_DOMAIN` | Variable in the Wrangler file | The subdomain of the answer addresses, for example `reply.example.org` |
| `EMAIL` | Send binding | `allowed_sender_addresses` lists each station address and each answer address |

The zone also needs:

- The station domain and the subdomain of the answer addresses, both set up in Email
  Sending, on a Workers Paid plan. Cloudflare counts each as its own sending domain.
- Email Routing for both, so that mail to the subdomain arrives.
- Each staff inbox as a verified destination address. Forwarding needs it, and
  mail to verified addresses is free and outside the daily sending limit.
- One routing rule for each station address and one for each answer address, all to
  this Worker. The subdomain gets no other rule.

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
