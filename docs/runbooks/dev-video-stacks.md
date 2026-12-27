# Dev video stacks

The development CMS (njpbs-site-dev, dev-admin.njpbs.org) uses its own copy of
the production video stacks. Both copies are in the same AWS account. Each video
template takes `NameSuffix`, which is empty for production and `-dev` for
development. Every dev bucket, role and queue name carries `-dev`, so the dev
roles grant access only to dev resources. `AllowedOrigin` sets the one admin
origin that browser CORS accepts. Both parameters default to the production
values, so a production stack update that omits them changes nothing.

Dev runs these parts of the pipeline: upload to S3, MediaConvert previews,
private R2 copies, Amazon Transcribe, clips and editor exports. Archive reads,
original-quality copies (Fargate), transcript audio staging, BYOK transcription,
video replacement cleanup and the video backup timer stay off in development.
Video replacement itself is on when `CMS_DEV_VIDEO_REPLACEMENT_ENABLED` is `true`;
its cleanup is then a dry run.
The local GPU transcription worker runs only for a test (see "Local worker test").

Run every AWS command from landofjawn with the `njpbs-admin` profile in Bash.
Dev Functions run as the dev project's default compute service account
(`functions/lib/production-service-account.js`), so the dev role trust pins that
account's token claims.

## Values

```bash
set -euo pipefail
export AWS_PROFILE=njpbs-admin AWS_REGION=us-east-2
ACCT=$(aws sts get-caller-identity --query Account --output text)
NUM=$(gcloud projects describe njpbs-site-dev --format='value(projectNumber)')
SA_ID=$(gcloud iam service-accounts describe "$NUM-compute@developer.gserviceaccount.com" \
  --project njpbs-site-dev --format='value(uniqueId)')
TEMPLATES=njpbs-cfn-templates-dev-$ACCT-us-east-2
ORIGINALS=njpbs-video-originals-dev-$ACCT-us-east-2
RENDITIONS=njpbs-video-renditions-dev-$ACCT-us-east-2
TAGS="njpbs-environment=development"
```

A metadata ID token from a service account carries the same number in `azp` and
`sub`, so `SA_ID` fills both `GoogleOAuth2ClientId` and
`GoogleServiceAccountUniqueId`.

## Create

The previews template is larger than the inline template limit, so CloudFormation
reads it from a template bucket whose objects expire after one day.

```bash
aws s3api create-bucket --bucket "$TEMPLATES" --create-bucket-configuration LocationConstraint=us-east-2
aws s3api put-public-access-block --bucket "$TEMPLATES" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-lifecycle-configuration --bucket "$TEMPLATES" --lifecycle-configuration \
  '{"Rules":[{"ID":"ExpireTemplates","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":1}}]}'

aws cloudformation deploy --region us-west-2 --stack-name njpbs-master-replicas-dev \
  --template-file infrastructure/boardwalk-s3/replica-template.json \
  --parameter-overrides NameSuffix=-dev --tags "$TAGS"

aws cloudformation deploy --stack-name njpbs-storage-dev \
  --template-file infrastructure/boardwalk-s3/storage-template.json --capabilities CAPABILITY_IAM \
  --parameter-overrides NameSuffix=-dev AllowedOrigin=https://dev-admin.njpbs.org --tags "$TAGS"

aws cloudformation deploy --stack-name njpbs-boardwalk-s3-federation-dev \
  --template-file infrastructure/boardwalk-s3/aws-role-federation.json --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides NameSuffix=-dev GoogleOAuth2ClientId="$SA_ID" GoogleServiceAccountUniqueId="$SA_ID" \
  --tags "$TAGS"

aws cloudformation deploy --stack-name njpbs-boardwalk-video-previews-dev --s3-bucket "$TEMPLATES" \
  --template-file infrastructure/boardwalk-video-previews/template-v1.json --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides NameSuffix=-dev AllowedOrigin=https://dev-admin.njpbs.org \
    GoogleOAuth2ClientId="$SA_ID" GoogleServiceAccountUniqueId="$SA_ID" DeploymentAccountId="$ACCT" \
    OriginalVideoBucketName="$ORIGINALS" RenditionBucketName="$RENDITIONS" \
  --tags "$TAGS"
```

The previews stack name starts with `njpbs-boardwalk-`, so its generated roles
fall under the replica buckets' deny rule for CMS and media roles.

One dev grant is not limited to `-dev` resources. The dev Step Functions
workflow role keeps the two statements that the `.sync` MediaConvert
integration requires, the same as production:

- `mediaconvert:GetJob` and `mediaconvert:CancelJob` on
  `arn:aws:mediaconvert:us-east-2:<account>:jobs/*`, with the condition
  `aws:ResourceTag/ManagedByService = AWSStepFunctions`
- `events:PutTargets`, `events:PutRule` and `events:DescribeRule` on the shared
  managed rule `rule/StepFunctionsGetEventsForMediaConvertJobRule`

MediaConvert job ARNs carry only a job ID, so a name suffix cannot separate dev
jobs from production jobs. Only the dev state machine assumes this role, and it
acts only on job IDs it created. The coordinator accepted this exception for
Joe on Dec. 14, 2026. If production jobs ever carry an environment tag, add an
`aws:ResourceTag` condition on that tag and remove this exception.

The budget covers resources that carry the stack tag. Amazon Transcribe jobs
carry no tag, so dev transcription spending falls outside it.

AWS accepts the cost allocation tag activation
(`aws ce update-cost-allocation-tags-status --cost-allocation-tags-status TagKey=njpbs-environment,Status=Active`)
only from the Organization management account. Agents do not use that
account's root login, so Joe runs the activation or names a role for it. Until
the tag is active, the budget reads $0.

```bash
aws budgets create-budget --account-id "$ACCT" --budget '{"BudgetName":"njpbs-dev-video","BudgetLimit":{"Amount":"25","Unit":"USD"},"TimeUnit":"MONTHLY","BudgetType":"COST","CostFilters":{"TagKeyValue":["user:njpbs-environment$development"]}}' \
  --notifications-with-subscribers '[{"Notification":{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN","Threshold":80,"ThresholdType":"PERCENTAGE"},"Subscribers":[{"SubscriptionType":"EMAIL","Address":"BUDGET_EMAIL"}]}]'
```

Private video copies use the R2 bucket `njpbs-dev-private-video`, in the same
Cloudflare account as `njpbs-dev-media`:

```bash
npx wrangler r2 bucket create njpbs-dev-private-video
npx wrangler r2 bucket cors set njpbs-dev-private-video --file infrastructure/boardwalk-private-video/cors.dev.json
npx wrangler r2 bucket lifecycle set njpbs-dev-private-video --file infrastructure/boardwalk-private-video/lifecycle.json
```

The read and write R2 tokens are scoped to that one bucket. The fleet credential
inventory names where they are kept. Store them in njpbs-site-dev Secret Manager as
`CMS_PRIVATE_VIDEO_R2_{READ,WRITE}_{ACCESS_KEY_ID,SECRET_ACCESS_KEY}`.

## Dev configuration

`config/functions-configuration.json` reads each dev video input from a
`CMS_DEV_*` variable in the GitHub `development` environment. Each value comes
from the stack outputs:

| Variable | Value |
| --- | --- |
| `CMS_DEV_MEDIA_AWS_VIDEO_ENABLED`, `CMS_DEV_MEDIA_PREVIEW_PROCESSING_ENABLED`, `CMS_DEV_MEDIA_TRANSCRIPT_PROCESSING_ENABLED`, `CMS_DEV_MEDIA_CLIP_PROCESSING_ENABLED`, `CMS_DEV_MEDIA_EDITOR_EXPORTS_ENABLED`, `CMS_DEV_PRIVATE_VIDEO_ENABLED`, `CMS_DEV_VIDEO_REPLACEMENT_ENABLED` | `true` |
| `CMS_DEV_MEDIA_AWS_VIDEO_ACCOUNT_ID` | `$ACCT` |
| `CMS_DEV_MEDIA_AWS_VIDEO_BUCKET`, `CMS_DEV_MEDIA_ORIGINAL_BUCKETS` | `$ORIGINALS` |
| `CMS_DEV_MEDIA_AWS_VIDEO_ROLE_ARN` | federation output for `njpbs-boardwalk-video-read-dev` |
| `CMS_DEV_MEDIA_AWS_RENDITION_BUCKET` | `$RENDITIONS` |
| `CMS_DEV_MEDIA_PREVIEW_CONTROL_ROLE_ARN`, `CMS_DEV_MEDIA_PREVIEW_WORKFLOW_ARN`, `CMS_DEV_MEDIA_TRANSCRIPT_CONTROL_ROLE_ARN`, `CMS_DEV_MEDIA_TRANSCRIPT_DATA_ROLE_ARN` | previews stack outputs |
| `CMS_DEV_PRIVATE_VIDEO_R2_BUCKET` | `njpbs-dev-private-video` |

Dev Amazon Transcribe jobs are named `njpbs-boardwalk-transcript-dev-<job id>`
(`functions/lib/video-transcript-processor.js`), which matches the dev
transcript roles' job-name scope.

## Local worker test

Set `CMS_DEV_MEDIA_TRANSCRIPT_LOCAL_ENABLED` to `true` in the GitHub `development`
environment and deploy to turn on local transcription. The paid fallback stays
off in development, so a local request never becomes a paid one. After the test,
remove the variable and deploy development again: the deployed Functions keep the
old value until then, and ordinary requests would wait for a worker that is gone.

The worker needs its own development credential. The Firestore document
`system/videoTranscriptionWorkerAuth` in the development project holds
`enabled`, `workerId` and `tokenSha256`; the 48-character token stays in the
credential store. More workers go in the same document's `workers` list, each with its
own `workerId`, `tokenSha256`, `enabled` and `rank`. A worker with
rank 0 takes every job, and the others help when it cannot. Render the worker with the development CMS API gateway origin as
`CMS_PRODUCTION_API_ORIGIN`; the Functions refuse a call that does not come through
the gateway. Start the worker by hand with
`infrastructure/boardwalk-transcription-worker/relay.py`, request a local-only
transcript, wait for `Worker job completed`, and stop the worker.

## Production update check

After any template change, create a change set for each production stack with the
new template and the previous parameter values, and confirm it lists no resource
changes. Do not execute it. Delete it after the readback.

## Teardown

1. Set every `CMS_DEV_*` video variable above to `false` or delete it, release
   dev, and confirm no dev video jobs are running.
2. Empty each dev bucket of every object version and delete marker, then delete
   the stacks in reverse order: previews, federation, storage, replicas. The
   buckets carry `DeletionPolicy: Retain`. Delete each one with
   `aws s3api delete-bucket` after the stacks are deleted.
3. Delete the budget (`aws budgets delete-budget --account-id "$ACCT" --budget-name njpbs-dev-video`),
   the template bucket, the R2 bucket, both R2 tokens, their pass entries and
   the four dev Secret Manager secrets.
