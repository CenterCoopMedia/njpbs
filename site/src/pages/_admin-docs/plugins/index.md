---
title: Plugins
description: "Open a plugin, read its status, update and approve its data, and place its figure on a page."
---

A plugin is an add-on that brings a set of numbers into Boardwalk and keeps them
current. Some plugins also add their own screen to the Boardwalk menu, where
staff enter the numbers.

These words appear on the plugin screens:

- A **dataset** is one set of numbers in Boardwalk, with its source and dates.
- A **release** is the version of a dataset for one reporting period. Readers
  see a release only after it is approved.
- A **feed** is an update that a plugin sends to Boardwalk.
- A **figure** shows a dataset on a page, with its chart, source and dates.

## Who does what

Each access level can also do everything in the rows above it.

| Access level | What you can do with plugins |
| --- | --- |
| Viewer | Open a plugin's own screens, if an admin included your access level. |
| Contributor | Create a dataset, draft changes to a dataset you own, and approve it while nothing public uses it. |
| Editor | Draft changes to any dataset, approve it while nothing public uses it, and add a figure to a draft page. |
| Publisher | Open **Plugins**, connect a plugin to a dataset, approve a dataset that public pages or downloads use, pause, and publish the page. |
| Admin | Install, update, turn on, turn off and remove a plugin, and choose who sees its screens. |

If you need a step that your access level does not include, ask a colleague at
the level named in the table. Publishers can also select **Ask an admin** on a
plugin's page.

## Open a plugin

A plugin can appear in two places in the menu:

- **Plugins**, under **Administration**, lists every installed plugin. Publishers
  and admins can open it. Select a plugin to see its status, its data and its
  recent activity.
- A plugin's own screens have an entry with the plugin's name, in the **Plugins**
  group. The entry appears when the plugin is on, has a screen that Boardwalk has
  built and reviewed, and is open to your access level.

You can move or hide a plugin's menu entry in
[your menu settings](../navigation-and-preferences/). If you expected an entry and do
not see it, ask an admin to check the plugin.

<figure class="admin-docs-screenshot">
  <a href="/images/admin-guide/plugins-library.webp"><img src="/images/admin-guide/plugins-library.webp" alt="The Plugins page lists three plugins. Each row shows the plugin's name, state, connections and the date it last published." width="1904" height="580" loading="lazy" decoding="async"></a>
  <figcaption><strong>The Plugins page.</strong> Each row shows a plugin and its state. The plugins and numbers are made up. <span class="admin-docs-image-note">Select the image to enlarge it.</span></figcaption>
</figure>

## What each status means

The **Plugins** page shows the status of each plugin. **Needs approval** appears
under **Held** when one dataset is held and new numbers wait for another.

| Status | What it means | What to do |
| --- | --- | --- |
| Off | Boardwalk takes no updates from the plugin, and its screens are closed. Published numbers stay on the site. | Ask an admin to turn it on if you need it. |
| Waiting for first feed | The plugin is connected to a dataset and has not sent any numbers yet. | Ask the plugin's owner to send the first feed. The steps are on the plugin's page, under **Send the first feed**. |
| Needs approval | New numbers have arrived and are not public yet. | A publisher checks them and selects **Approve**. |
| Not connected | The plugin is on, but no dataset takes its numbers. | A publisher opens the plugin and connects a dataset. |
| On | The plugin is on, and nothing needs your attention. | Nothing. |
| Held | Boardwalk cannot publish an update now. The last approved numbers stay on the site. | Open the plugin and select the dataset named beside **Held**. Its connection gives the reason. |
| Paused | A publisher stopped the updates. The last approved numbers stay on the site. | A publisher selects **Resume** when updates can start again. |

Two messages can appear beside a dataset under **Data connections**:

- **Held** gives the reason. If staff have a draft or review open on the same
  dataset, have it approved or discard it. If the message says to reconnect the
  dataset, a publisher selects **Reconnect** and confirms. Then the publisher approves
  the next feed.
- **Last feed failed** means that the newest update did not pass Boardwalk's
  checks. Send the message to the plugin's owner. It clears when a good update
  arrives.

The plugin's owner and GitHub contacts are under the plugin's name. If you do not
know them, ask an admin.

## Update a dataset

First find out how the dataset gets its numbers.

**The plugin sends updates by itself.** You have nothing to enter. The plugin's
owner sends a feed, and Boardwalk checks it.

**The plugin has its own screen.** Open the screen from the menu, enter the new
numbers and save the draft. Follow the plugin's own buttons to send the draft for
review.

**Staff keep the dataset in Boardwalk.** Use these steps:

1. Open **All content** and select **Datasets**.
2. Select **Edit dataset** beside the dataset.
3. Select **Start next reporting release**. To fix numbers that are already
   public, select **Correct a reporting release** instead.
4. Change the values, the dates and the source. Check each value against the
   source.
5. Select **Save draft**.
6. If you see the button that starts with **Approve**, you can approve the draft
   yourself. If not, public pages or public downloads use this dataset. Select
   **Request review**, then tell a publisher.

If you started a draft by mistake, open the dataset and select **Discard draft**. Enter
the reason, then select **Confirm discard**. The dataset goes back to its approved
release. To read the draft and the reason later, select **Discarded drafts**, then
**View this draft**. You cannot get the draft back.

If you created a dataset that was never approved, you can select **Discard dataset**.
Boardwalk archives it with its values. Only a publisher or an admin can bring it back,
with **Bring back this dataset**. If somebody else created the dataset, ask a publisher
or an admin to archive it.

An unfinished draft stops a connected plugin from updating the same dataset. The
plugin shows **Held** until the draft is approved or discarded.

## Fill a table from a file

A **table** is a dataset with one row for each town, school district or other place, and up
to 10 numbers in each row. Its rows come from a CSV file.

To make a table, open **Datasets** and select **New table**. For the next year, open the table
and select **Start next reporting release**. The columns stay, and the rows start empty. Then:

1. Open the source file in a spreadsheet. Save the sheet with the rows as CSV UTF-8.
2. Select **Choose a CSV file**. A new table asks which columns hold the code, the
   name, the group and the numbers. Choose them, then select **Read the rows**.
3. If the file has a problem, Boardwalk names the row and the reason, and the table does not
   change. Correct the file and choose it again.
4. If the source has figures for each group, such as each county, choose that file too.
5. Compare the rows that Boardwalk shows with the source. Read the list of the largest
   changes from the last approved release.
6. Update the period, the dates and the source, then select **Save draft**.

If a row or a column is new, missing or renamed, Boardwalk lists it. Approval then needs the
reason in the **Change note**.

To show a table on a page, add a **Data figure** and choose the table. Readers get a search
where they find their town or district. See **Show a table with a search** below. The files
of a table follow the same rules as those of any dataset.

## Approve a release

<figure class="admin-docs-video">
<video controls preload="none" playsinline width="1280" height="720" poster="/guide-content/videos/plugin-figure.jpg" aria-label="Approve a plugin's numbers and place the figure" src="/guide-content/videos/plugin-figure.mp4">
<track kind="chapters" src="/guide-content/videos/plugin-figure.vtt" srclang="en" label="Chapters" default></track>
</video>
<figcaption>Approve a plugin's numbers and place the figure. <a href="/guide/video-tutorials#approve-a-plugins-numbers-and-place-the-figure">Open this video in the tutorial list</a>.</figcaption>
</figure>

<p>Transcript: Approve a plugin's numbers and place the figure. <a href="/guide/video-tutorials#approve-a-plugins-numbers-and-place-the-figure">Read the full transcript in the tutorial list</a>.</p>

Compare the numbers and dates with the source before you approve.

- If nothing public uses the dataset, anyone who can edit it can approve it.
- If a published page shows the dataset, or readers can download it, only publishers
  and admins can approve. After approval, readers can see the new numbers.

The display rights and the permission evidence are optional. The dataset shows a
reminder until you add them. If someone set **Display rights** to **denied**, nobody
can approve the dataset.

**A draft that staff saved:**

1. Open **All content**, select **Datasets**, then select **Edit dataset**.
2. Check the values. Boardwalk says how many published figures will change.
3. Select the button that starts with **Approve release** or **Approve
   correction**.

**The first feed from a plugin:**

1. Open **Plugins** and select the plugin with the status **Needs approval**.
2. Under **Data connections**, select **Approve**. Boardwalk lists everything that differs
   from the published release, such as a category, a comparison or a margin of error. For a
   first feed, it lists everything that the feed publishes. The history and a link to the
   source are there too.
3. Compare the numbers with the source. If they are right, select **Approve and
   publish**. If they are wrong, select **Cancel**, then **Decline**. Give the reason and
   tell the plugin's owner. The published numbers stay as they are.

After you approve a plugin's first feed, its later feeds publish without another
approval. To check every feed first, select **Approve each feed before it publishes**
under **Data connections**. If someone connects the plugin to a dataset again, the next
feed waits for approval.

<figure class="admin-docs-screenshot">
  <a href="/images/admin-guide/plugins-detail.webp"><img src="/images/admin-guide/plugins-detail.webp" alt="A plugin's page says Needs approval. Under Data connections, one dataset has the buttons Approve and Pause, and the other has Place on a page and Pause." width="1330" height="1167" loading="lazy" decoding="async"></a>
  <figcaption><strong>The plugin's page for a publisher.</strong> The first dataset waits for approval. The second has published, so it has <strong>Place on a page</strong>. The plugin and its numbers are made up. <span class="admin-docs-image-note">Select the image to enlarge it.</span></figcaption>
</figure>

## Pause updates

Pause a dataset when its numbers look wrong or its source has a problem.

1. Open **Plugins** and select the plugin.
2. Under **Data connections**, select **Pause** beside the dataset. It takes effect
   at once.

Pausing does not remove numbers that are already public. If a public number is
wrong, correct the dataset as well.

Select **Resume** to allow updates again. To stop the whole plugin and close its
screens, ask an admin to turn it off. Boardwalk does not go back for updates that
a plugin sent while it was off.

## Place a figure on a page

You can place a figure with a dataset that has an approved release. You can also choose
a draft that nothing public uses. Select **Review values**, then **Approve and use this
dataset**. The figure gets exactly the version you reviewed.

1. Open **Plugins** and select the plugin.
2. Under **Data connections**, select **Place on a page**. You can do this before the
   plugin sends its first feed. If its first feed waits for approval, approve it first.
3. Choose a page.
4. In the page editor, select **Add**, then **Data figure**. Boardwalk selects the
   plugin's dataset for the first figure you add.
5. Under **Display**, choose **Compact** or **Expanded**.
6. To change more, open **More options**. Show only the number, the chart or the table.
   Write your own heading and introduction. Clear a box to hide the comparisons, the
   categories, the method note or the download line. The preview shows the result.
7. Save, preview and publish the page as usual.

### Show a table with a search

A data figure with a table shows a search, a card and the full list. The card has the first
five numbers of the town that a reader chooses, beside its county and the state.

1. In the page editor, select **Add**, then **Data figure**, then **Choose dataset**.
2. Find the table, select **Review values**, then **Use this approved dataset**.
3. Under **More options**, write a heading, such as "Find your property tax".
4. In the preview, type the name of a town and check its numbers against the source.

- The full list is closed at first. It has every row and every number. Readers whose browser
  runs no scripts use this list.
- The order of the columns in the table decides which five numbers the card shows.
- To link to one town, choose it on the public page and copy the address. The address then
  ends with the town, for example `?town=absecon-city-atlantic`.
- A step of a scroll story cannot show a table.

### Use a chart that the plugin draws

Some plugins draw their own charts. The plugin's page lists them under **Charts for
pages**, each with a preview. Select **Place on a page** next to the chart you want, then
follow steps 3 and 4 above.

You can also change the chart of a figure that is already on a page or in a post. Open the
figure and choose under **Chart**. The choice appears when a plugin draws a chart for the
figure's dataset.

- Select **Phone** and **Computer** to see both previews. If the chart is higher than its
  box, Boardwalk offers a larger size. You can also set the height under **More options**.
- A plugin's chart always shows the latest approved release.
- To go back, choose **Boardwalk chart**. If an admin turns the plugin off, readers see
  Boardwalk's chart in the same place.

If you cannot open **Plugins**, or you want the figure in a post, open the page or
post in the editor. Select **Add**, **Data figure**, then **Choose dataset**.

Check the **Version** choice before you publish:

- **Use the latest approved release** keeps the figure current. Boardwalk
  selects this for a new figure. A scheduled page or post shows the release that
  is the latest when it goes live.
- **Keep this reporting release** keeps the same reporting period after later
  releases. A correction to that release still changes the figure. Use it when a
  story reports on one period. A figure keeps this choice when you change its dataset.

## What happens after an update

1. Boardwalk checks the new numbers. It publishes them, or it waits for an approval.
2. Published figures set to **Use the latest approved release** change to the new
   numbers. You do not publish the page again.
3. Figures set to **Keep this reporting release** change only when a publisher approves
   a correction to that release.
4. The words around a figure do not change. Read each page that shows the figure,
   and fix any sentence that repeats an old number.

To find those pages, open the dataset and select **Where this dataset is used**.
**Check public update** says whether each page has the new numbers. On the plugin's
page, **Last published** and **Recent activity** show when the numbers changed.

If a plugin's update does not arrive, wait for the next check. Boardwalk looks for
missed updates at 8 a.m. and 8 p.m. Eastern time.

## Install and connect a plugin

An admin installs a plugin, and a publisher connects it.

1. An admin opens **Plugins**, selects **Install a plugin** and pastes the plugin's
   GitHub link.
2. The admin selects **Review install** and reads what the plugin can do.
3. Under **Who sees its screens**, the admin chooses the lowest access level that
   needs them, then selects **Install**.
4. The new plugin is off. The admin selects the **Off** switch, then **Turn on**.
5. A publisher opens the plugin. Under **Data connections**, the publisher chooses an
   approved dataset and selects **Connect**.
6. If no dataset fits, the publisher selects **Create from example**, checks every
   value, and has the first release approved. Then the publisher returns to the
   plugin and connects it.
7. The plugin's owner sends the first feed, and a publisher approves it.

The first version you install does not open its own screens, and the plugin's page says
so under **Access**. They open after the plugin's owner publishes a newer version,
Boardwalk builds and reviews it, and an admin installs the update. When a newer version is ready, the plugin's page shows **Update
available** to admins. The admin selects **Review update** and follows the
steps on the screen.

On a narrow window, select **About this plugin** to see the publishing, access and
software details.

An admin can also select **Remove plugin**. Its published numbers stay on the site.

## Share the data

Readers, reporters and partners can download some datasets as a spreadsheet file
(CSV) or a JSON file. Send them to
[Download a dataset](https://njpbs.org/api/#download-a-dataset), which explains
the addresses, the dates and how to cite the data.

A dataset that a public page uses has a download unless **Export rights** is set to
**denied**. A dataset that no page uses has one only when **Export rights** is set to
**allowed**. Set it in **Edit dataset**. For a dataset that a plugin updates, ask the
plugin's owner to set it in the feed. **Public download license** is optional. Readers
see it near the source on the Data Hub page and under a data figure, and in the files.
If it is empty, the files name the source and its address but no license.

To see a dataset's addresses, open it in **Datasets** and select **Public downloads**.
Select **Copy** beside CSV or JSON. If there is no download, the section says why.
