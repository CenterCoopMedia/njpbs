# NJ Spotlight podcasts

The podcasts of the old NJ Spotlight site have a list at `/njspotlight/podcasts/`, a page for each show and a feed for
each show. The pages work on development only until management approves the move (#1395).

- `packages/content-core/src/spotlight-podcasts.ts` lists the shows, their host feeds, app links and old addresses.
- `scripts/import-spotlight-podcasts.mjs` reads the public feeds and show pages of the hosts and saves each episode in
  the NJ Spotlight story database (`cms-api/src/spotlight-stories.ts`).
- `workers/src/public-archive-podcast.ts` makes the pages and the feeds.

The audio stays with the podcast hosts, Podbean and SoundCloud. An account that ends takes its audio away from these
pages, from the players in the stories and from the podcast apps.

## Load the episodes

The first argument is the [interchange file](wordpress-archive-interchange.md). It connects an episode to the story
about it. The first command writes nothing. `--apply` needs `CMS_DEV_API_ORIGIN` and `CMS_EDGE_ORIGIN_SECRET`.

```sh
node scripts/import-spotlight-podcasts.mjs archive.ndjson --project njpbs-site-dev
node scripts/import-spotlight-podcasts.mjs archive.ndjson --project njpbs-site-dev --apply
```

A rerun replaces the episodes of each show. The script stops when it cannot read every episode that the host counts, so
a changed host page cannot remove episodes.

## Subscribers and the switch day

No podcast app reads a feed from the old WordPress site. The apps read the feeds of Podbean and SoundCloud, so the
switch of the old site to this site changes nothing for subscribers. **Do nothing with the feeds on the switch day.**
Keep the host accounts active.

Our feeds are for one case: an account at a host must end. They hold the same episodes as the host feeds, with the same
IDs, dates and files, so the apps do not show old episodes as new.

### Move a show to our feed

1. Copy the audio files to our media store and change the `audio` addresses in the story database. Without this step the
   episodes stop with the account.
2. Serve the pages and feeds in production.
3. Open our feed, for example `/njspotlight/podcasts/hey-nj/feed/`. Compare the number of episodes and the `guid` values
   with the host feed. Stop when one is different.
4. Set the redirect at the host. It sends a 301 answer, so every app that reads the feed follows it.
   - Podbean: **Settings > Feed > Advanced Feed Settings > Redirect to a New Feed**.
   - SoundCloud: **Settings > Content > Subscriber redirect**.
5. Request the old feed address and check that it answers 301 with our address.
6. Check each directory:
   - Apple Podcasts: it follows the redirect. In Apple Podcasts Connect, the feed address of the show changes to ours.
   - Spotify: it follows the redirect. If the address does not change, enter ours in the show settings of Spotify for
     Creators.
   - Amazon Music, iHeart and the other apps: they follow the redirect. If a new test episode does not appear there,
     change the address in the account of that directory.
7. Keep the redirect and the host account for four weeks or longer. Apple asks for at least four weeks.
8. Do not run the import again for this show. The redirect makes the script read our own feed.
