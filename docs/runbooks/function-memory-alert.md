# Function memory alert

Cloud Run stops an instance that passes its memory limit and writes one log
line ("Memory limit of 256 MiB exceeded with 259 MiB used"). A stopped instance
cannot report itself, so the alert reads the log from outside the Functions.

**Status: not created.** Nothing in this file has been run. The commands follow
the published gcloud reference. They were not executed, because the machine
that wrote them has no gcloud. Creating anything here is a production change
that Joe approves.

## What it sends

One message when one service is stopped for memory 5 or more times in 10
minutes. While that incident is open, a second burst of the same service sends
no new message. The incident closes when a new count is below the limit. If the
log metric stops sending data, the 1 hour auto-close timer starts after a delay
of at least 15 minutes, so the incident can stay open for more than 75 minutes
after the last stop.

## Who receives it

The target is the agents. Joe does not get an alert that he must pass on.

1. The policy sends email to the agent mailbox through a new email channel,
   "Agent mailbox". The subject is always `NJ PBS function memory alert`.
2. The fleet's `er-alerts` watch reads that mailbox every minute and writes one
   event to the coordinator event log.
3. The coordinator reads the memory graph and the stop times, then assigns the
   fix: the cause, or the Function's limit.
4. Joe gets a message only when no coordinator is active. The watch already does
   this for its other alerts. An event that a coordinator read and did not act
   on does not reach Joe by itself.

**Needed before step 2 of this runbook: a change to the watch.** Today it accepts
alerts only from Event Runner senders, and it drops other new mail to the agent
mailbox. It needs one rule: Google Cloud's alert sender, a passed DKIM check for
Google's domain, and the exact subject above. The event holds the service name
and the message ID, with no mail body. That change belongs in the fleet agents
repository with its own test.

## Cost

Prices are from the Cloud Monitoring pricing page, read Dec. 2, 2026.

- The log metric is a user-defined counter, which is a chargeable custom metric.
  Each data point counts as 8 bytes. The first 150 MiB a month for each billing
  account is free, then $0.2580 for each MiB. Other metrics charged by bytes on
  the same billing account use the same free amount.
- Points are written only for minutes with stops, and a zero beside them: at
  most 3 points for each stop. 10,000 stops a month give at most 0.23 MiB: $0
  inside the free amount, or about $0.06 if other metrics already used it.
- The policy has no charge today. No sooner than Sept. 1, 2027, the planned
  price is $0.35 a month for each metric reference in a policy, plus $0.50 per
  1,000,000 points returned. This policy has 1 metric reference.

## 1. Look first (read only)

Set the project in the shell. Do not write it in this repository.

```bash
: "${PROJECT:?Set the project ID}"
gcloud beta monitoring channels list --project "$PROJECT" --format="table(name,type,displayName,enabled)"
gcloud monitoring policies list --project "$PROJECT" --format="table(name,displayName,enabled)"
gcloud logging metrics list --project "$PROJECT" --format="table(name,filter)"
```

Roles: Monitoring NotificationChannel Viewer and Monitoring AlertPolicy Viewer
(or Monitoring Viewer) for the first two, Logs Viewer for the third. The fleet's
CMS reader service account has Monitoring Viewer and Logs Viewer on both
projects. If a policy already covers memory stops, stop and extend that one. Do not use a channel that sends to Joe.

## 2. Create

Roles: Logs Configuration Writer for the metric, Monitoring AlertPolicy Editor
for the policy, Monitoring NotificationChannel Editor for the channel. gcloud
also needs Service Usage Consumer (`serviceusage.services.use`) on the project
in every section below and in step 1, unless another role gives it.

```bash
: "${PROJECT:?Set the project ID}" "${MAILBOX:?Set the agent mailbox address}"
gcloud beta monitoring channels create --project "$PROJECT" --display-name="Agent mailbox" \
  --type=email --channel-labels=email_address="$MAILBOX" --format="value(name)"
```

The command prints the full channel name. Set it as `CHANNEL`, then run:

```bash
: "${PROJECT:?Set the project ID}" "${CHANNEL:?Set the full channel name}"
gcloud logging metrics create function_memory_stops --project "$PROJECT" \
  --description="Instances stopped for exceeding their memory limit" \
  --log-filter='resource.type="cloud_run_revision" AND textPayload=~"Memory limit of [0-9]+ MiB exceeded"'
gcloud monitoring policies create --project "$PROJECT" \
  --policy-from-file=docs/runbooks/function-memory-alert.policy.json --notification-channels="$CHANNEL" \
  --format="value(name)"
```

The last command prints the full policy name. Keep it and the channel
name for a rollback, outside this repository.

The metric counts only lines that arrive after its creation. The first
policy evaluation can need some minutes.

## 3. Test

The service name below exists only in the log line. Role: Logs Writer.

```bash
: "${PROJECT:?Set the project ID}"
for n in 1 2 3 4 5 6; do
  gcloud logging write memory-alert-test "Memory limit of 256 MiB exceeded with 259 MiB used (test $n)" --project "$PROJECT" \
    --severity=ERROR --monitored-resource-type=cloud_run_revision \
    --monitored-resource-labels=project_id="$PROJECT",service_name=memory-alert-test,revision_name=test,location=us-central1,configuration_name=test
done
```

Expected: 1 email in the agent mailbox that names `memory-alert-test`, then 1
event in the coordinator event log, and no message to Joe. Record the time of
the write, the email and the event. Then list the incident in the Monitoring console and
let it close by itself.

## Rollback: delete the alert

This is not part of the setup. After a passed test the alert stays active. Use
this section only to remove the alert.

Roles: the same as in step 2. Delete the policy first, because it uses the
metric, and the channel last. If the name from step 2 is lost, list the policies again and take the
one with the display name "Function stopped for memory". If more than one has
that name, read each one with `gcloud monitoring policies describe` before you
delete.

```bash
: "${PROJECT:?Set the project ID}"
gcloud monitoring policies list --project "$PROJECT" \
  --filter='displayName="Function stopped for memory"' --format="table(name,displayName,enabled)"
```

```bash
: "${PROJECT:?Set the project ID}" "${POLICY:?Set the full policy name from step 2}" "${CHANNEL:?Set the full channel name from step 2}"
gcloud monitoring policies delete "$POLICY" --project "$PROJECT"
gcloud logging metrics delete function_memory_stops --project "$PROJECT"
gcloud beta monitoring channels delete "$CHANNEL" --project "$PROJECT"
```
