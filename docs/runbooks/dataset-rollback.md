# Put earlier dataset numbers back

Use this when an approved dataset release has wrong numbers and the public site must show the earlier ones.

Boardwalk has no button that makes an earlier release the latest one again. Correct the latest release and type the
earlier numbers. A correction of an older release does not change the figures and downloads that follow the latest one.

## Who can do it

A person who may edit the dataset and has the publisher right.

## Steps

1. In Boardwalk, open **Library**, then **Datasets**, and open the dataset.
2. Get the earlier numbers. Open the CSV of the earlier revision:
   `https://njpbs.org/api/v1/datasets/<dataset id>/<release id>.csv?revision=<n>`. The download links under a figure
   that showed those numbers have this address.
3. Select **Correct a reporting release**. In the row marked **Latest release**, select **Correct this release**.
4. Type the earlier numbers: the headline value, the observations and, if they changed, the periods, comparisons,
   categories, dates and source. Write in **Change note** why the numbers go back. The change note is public.
5. Select **Save draft**, then **Approve correction and update … uses**.
6. Open each page that uses the dataset and read the text around the figure.

If the approve button is off, the public update of the previous approval is not verified yet. Wait, then select
**Check public update**. This usually takes less than a minute: the button opens when each page and story
with the figure shows the new number. Search, lists and feeds follow a few minutes later. After an archive, the check
also waits for them.

If the numbers are wrong and there are no good ones, use **Archive dataset**. It removes the public figures and answers
410 for the downloads. An approved dataset cannot come back from the archive.

## Measured times

Measured on Dec. 23, 2026, with test datasets. The time starts when Boardwalk shows the approval.

| Step | Where | Page, chart embed and number embed | API and CSV |
| --- | --- | --- | --- |
| Release 2 replaces release 1 | Development | 5 seconds | 48 seconds |
| Back to the numbers of release 1 | Development, two runs | 2 and 3 seconds | 56 and 3 seconds |
| Release 2 replaces release 1 | Production, no page | Not measured | 41 seconds |
| Back to the numbers of release 1 | Production, no page | Not measured | 37 seconds |

The API and CSV addresses with `latest` can serve a stored copy for up to 60 seconds. Boardwalk verified the public
update of one page 2 to 3 minutes after an approval, and the next approval waits for that.

An address with `?revision=<n>` keeps the numbers of that revision after the correction.

## After a plugin feed

A dataset that a plugin updates gets the next feed on top of the correction. Pause the connection in **Plugins** before
you put earlier numbers back, and resume it when the plugin sends correct numbers again.
