# Function memory alert

Cloud Run stops a Function instance that passes its memory limit and writes one
log line ("Memory limit of 256 MiB exceeded with 259 MiB used"). The stopped
instance cannot report itself, and its open requests answer 503 or 500. One
stop is enough to fail a staff action or a reader's page.

## How it is watched

The fleet's access checker reads these lines in the production project every
10 minutes with the read-only CMS reader account (`access-check.py
function-memory` and the `njpbs-function-memory` timer in the jawn-ops
repository, `docs/agent-access-check.md`). A service's first stop writes one
`njpbs-function-memory` event to the coordinator event log. Later stops of the
same service belong to that incident until six 10-minute windows of log time
pass without one. A failed read also writes one event. No email or message
goes to a person.

No Cloud Monitoring policy is used: no agent account may create one, and the
watch needs none (checked Dec. 18, 2026).

## When the event arrives

1. Read the service's stops and its 5xx responses from the logs with the reader
   account. Filter: `resource.type="cloud_run_revision" AND
   textPayload=~"Memory limit of [0-9]+ MiB exceeded"`, plus
   `resource.labels.service_name="<service>"`. For the failed requests use
   `httpRequest.status>=500` on the same service and minutes.
2. Name the cause in code. Reduce memory use first: requests on one instance
   share its memory up to the Function's `concurrency`.
3. A higher memory limit changes cost. Give the coordinator the number before
   you raise one.

Past causes: `cmsGetPublicPage` (Nov. 24 to Dec. 2, 2026; #1070, #1080) and
`cmsListMedia` keyword search (Dec. 15 and 17, 2026; #1067).
