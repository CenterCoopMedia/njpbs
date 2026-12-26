# The video window

This page maps what staff do in the window that opens from a video in the media
library, and where each action is. Keep it current when an action moves. The
arrangement comes from [#1490](https://github.com/CenterCoopMedia/njpbs/issues/1490).

The map comes from the code and from the problems staff reported in #1490.
[Usage counts](boardwalk-usage.md) cover the Videos screen, transcription
requests and clip requests. They do not count opened videos, playback,
downloads or corrections, so the counts cannot rank these paths.

## The layout

Two columns, side by side when both fit:

- **Header**: previous and next video, the facts line (length, size, transcript
  status and more), **Download**, bookmarks, favorite, **Copy link**, **Close**.
- **Watch & details**, on the left: the player, **Clip, copies and exports**,
  and the **Details**, **Comments** and **Your review** tabs. **Clip, copies
  and exports** is closed at first and holds **Create a clip**, the broadcast
  copy and the exports. The **Comments** bar under the player shows where each
  comment is, opens it, and seeks in steps of 0.01 seconds. The help button
  beside it lists the player's keys. In a tall window the player is larger. A
  small video grows to one and a half times its own width at most.
- **Transcript**, on the right: the transcript, or the form that requests one.

At narrow widths, the player and the transcript share one scroll. **Clip**,
**Transcribe**, **Details** and **Comments** stay in a bar at the bottom of the
screen. Clip, Details and Comments open sheets over the page. Escape or Back
closes the top sheet and leaves the window open.

**View**, beside **Clip, copies and exports**, holds the player size and the wide
column. The transcript buttons show icons. Each one has a tooltip and a name for screen readers. Staff who choose text
controls in their account settings see words instead.

Only videos in the staff video library (`video-library`) have the transcript
column. Other sources show the player beside the details.

## Staff paths

| Staff want to | Where they do it | What happens |
| --- | --- | --- |
| Watch or check a video | The player, in the first view | The web copy plays when it is ready. The facts line says whether a transcript exists. |
| Go through several videos | Previous and next in the header, or the left and right arrow keys. A field, the player, the transcript and the clip tools keep those keys for themselves. | The window stays open and shows the next video in the list's order. |
| Request a transcript | The Transcript column. With no transcript yet, it shows the settings and **Transcribe video**. | The request and its status stay in that column. At narrow widths, **Transcribe** in the bottom bar moves focus there. |
| Read or search a transcript | The Transcript column | The search field is at its top. **Follow playback**, the first button beside the heading, keeps the spoken passage in view. |
| Correct a transcript | **Edit transcript** or **Rename speakers** beside the Transcript heading, or the menu on a passage | The player stays available while staff type. |
| Finish a transcript | The bar under the passages: **Mark reviewed**, **Review status**, **Timing tools** | These open over the passages, so the text does not move. |
| Check and approve captions | **Check and approve captions**, above the passages | It loads all passages and shows the captions on the video. A saved correction ends the approval. |
| Get captions | **Captions** beside the Transcript heading | The same files, and more formats, are in **Download** in the header. |
| Make a clip | **Clip, copies and exports** under the player, then **Create a clip**. Also **Select passages** beside the Transcript heading, or **Use passage as clip** in a passage's menu | All three open the same clip tools. Choosing a range does not start an export. |
| Make a broadcast copy or an edit file | **Clip, copies and exports**, or **Broadcast & editing exports** in **Download** | Both open the same tools. |
| Add a title, description, rights or tags | The **Details** tab | **Save details** follows the fields. |
| Comment on a moment | The **Comments** tab, or C with the player focused | The comment also shows on the player's timeline and beside its passage. |
| Replace or delete a video | The end of the **Details** tab | Delete is last, after Save details, and asks for confirmation. |
| Choose the new file of a video that is on the site | **Watch and choose** under **File versions**, in the **Details** tab | Readers keep the current video until staff play the new one and use it. |
| Share a video with a colleague | **Copy link** in the header | The link opens this video at the current time, for signed-in staff only. |

The window has no publish or embed action. Staff add a library video to a page or
a post with a video block. A post can also use it as lead media or in a scroll
story. Publishing that content makes the public copy of the video
([public-video.js](../../functions/lib/public-video.js)).

Approved captions for that original file reach the public player's captions
menu. A correction stays private until staff approve it. When a video has no
approved captions, Boardwalk includes a reminder after publishing or scheduling.

## Rules for changes

- Put an action beside the thing it changes, not in a general list of buttons.
- An action may have a second entrance, but both open the same tools.
- An action never scrolls the window to a part the staff member did not ask for.
- Resizing the window never discards unsaved work.

## Source

- [SourceMediaLibrary.tsx](../../admin/src/routes/SourceMediaLibrary.tsx):
  `VideoPreview` (header, keys, unsaved changes) and `VideoViewerBody` (columns,
  sheets, player)
- [VideoViewerCreateGroups.tsx](../../admin/src/components/media/VideoViewerCreateGroups.tsx):
  the groups under the player and the bar at narrow widths
- [VideoProductionTools.tsx](../../admin/src/components/VideoProductionTools.tsx):
  transcript requests, clips, exports and the download list
- [TranscriptEditor.tsx](../../admin/src/components/TranscriptEditor.tsx):
  the transcript toolbar, passages and review bar
- [VideoDetailsInspector.tsx](../../admin/src/components/media/VideoDetailsInspector.tsx):
  the three tabs
- [media-labels.ts](../../admin/src/lib/media-labels.ts): the shared labels
- [video-viewer-panes.spec.ts](../../admin/tests/visual/video-viewer-panes.spec.ts):
  browser tests of the layout
