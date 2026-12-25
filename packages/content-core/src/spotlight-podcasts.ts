/** Below one address, so that no story can have the address of a show. */
export const PODCASTS_PATH = "/njspotlight/podcasts/";

/** A podcast of the old NJ Spotlight site. The audio stays with the podcast host. */
export interface PodcastShow {
  /** The address name, and the name of the picture in /brand/podcasts/. */
  slug: string;
  title: string;
  summary: string;
  /** The feed that the podcast apps read. */
  hostFeed: string;
  /** The show page of the host. A SoundCloud feed holds every episode, so it needs no page. */
  hostPage?: string;
  /** The large square picture for podcast apps. */
  artwork: string;
  /** Categories of Apple Podcasts. A name after the first one is a part of the first. */
  category: [string, string?];
  /** Paths on the old site, without the slash at each end. */
  oldPaths: string[];
  /** The day of the last episode. Every show has ended. */
  lastEpisode: string;
  apps: { name: string; url: string }[];
}

const podbeanArtwork = (name: string) => `https://pbcdn1.podbean.com/imglogo/image-logo/${name}`;

/** Newest show first. */
export const PODCAST_SHOWS: readonly PodcastShow[] = [
  {
    slug: "nj-spotlight-news",
    title: "NJ Spotlight News with Briana Vannozzi",
    summary: "The weeknight newscast of NJ PBS as a podcast.",
    hostFeed: "https://feed.podbean.com/njspotlightnews/feed.xml",
    hostPage: "https://njspotlightnews.podbean.com/",
    artwork: podbeanArtwork("15933914/20231204_1500_PodBeanv2_jbyrd7.jpg"),
    category: ["News", "Daily News"],
    oldPaths: [],
    lastEpisode: "2026-09-30",
    apps: [
      { name: "Apple Podcasts", url: "https://podcasts.apple.com/us/podcast/id1672643164" },
      { name: "Spotify", url: "https://open.spotify.com/show/0Udy5vptF8CwKmQUv9wcAG" },
      { name: "Amazon Music", url: "https://music.amazon.com/podcasts/8809610b-7f29-47a8-9161-2d10d6a8e439" },
      { name: "iHeart", url: "https://iheart.com/podcast/109141498" },
    ],
  },
  {
    slug: "hey-nj",
    title: "Hey, NJ",
    summary:
      "A podcast for New Jerseyans who want to know things: property taxes, state politics and what is happening in New Jersey, with a focus on affordability, accessibility and accountability.",
    hostFeed: "https://feed.podbean.com/heynj/feed.xml",
    hostPage: "https://heynj.podbean.com/",
    artwork: podbeanArtwork("20547704/underthedome.jpg"),
    category: ["News", "Politics"],
    oldPaths: ["podcasts/hey-nj"],
    lastEpisode: "2026-06-15",
    apps: [
      { name: "Apple Podcasts", url: "https://podcasts.apple.com/us/podcast/id1810538882" },
      { name: "Spotify", url: "https://open.spotify.com/show/5kremi6MJ721Blmnhu17ZL" },
      { name: "Amazon Music", url: "https://music.amazon.com/podcasts/57442267-ca67-4fc3-bc4f-594969682661" },
    ],
  },
  {
    slug: "hazard-nj",
    title: "Hazard NJ",
    summary:
      "An investigative series about the ways climate change and extreme weather affect hazardous Superfund sites across New Jersey.",
    hostFeed: "https://feed.podbean.com/HazardNJ/feed.xml",
    hostPage: "https://hazardnj.podbean.com/",
    artwork: podbeanArtwork("14198379/20220415_HazardNJ_AlbumArt_2500.jpg"),
    category: ["Science"],
    oldPaths: ["podcasts/hazard-nj"],
    lastEpisode: "2025-01-16",
    apps: [
      { name: "Apple Podcasts", url: "https://podcasts.apple.com/us/podcast/id1622849571" },
      { name: "Spotify", url: "https://open.spotify.com/show/30cCzv4iuGTIdr44eyHIfS" },
      { name: "Amazon Music", url: "https://music.amazon.com/podcasts/f36c7ea7-0e39-48be-b9aa-a2914be8a837" },
    ],
  },
  {
    slug: "election-exchange",
    title: "NJ Decides Election Exchange",
    summary:
      "One-on-one conversations with the candidates for Congress and Senate in the 2022 and 2024 elections, from the NJ Spotlight News team.",
    hostFeed: "https://feed.podbean.com/njdecides2022electionexchange/feed.xml",
    hostPage: "https://njdecides2022electionexchange.podbean.com/",
    artwork: podbeanArtwork("15278660/20240809_NJD_ElectionExchange_PodcastThumb_9c2ikk.jpg"),
    category: ["News", "Politics"],
    oldPaths: ["podcasts/election-exchange-2022", "podcasts/election-exchange-2024"],
    lastEpisode: "2024-10-11",
    apps: [
      { name: "Apple Podcasts", url: "https://podcasts.apple.com/us/podcast/id1650468022" },
      { name: "Spotify", url: "https://open.spotify.com/show/2m0Hst2dmSiaftBvfRgJvF" },
      { name: "Amazon Music", url: "https://music.amazon.com/podcasts/b59f814f-e44c-45fb-94ea-cc5cd0f11c6e" },
    ],
  },
  {
    slug: "conference-series",
    title: "NJ Spotlight Conference Series",
    summary: "Recordings of the NJ Spotlight roundtables and conferences from 2015 to 2020.",
    hostFeed: "https://feeds.soundcloud.com/users/soundcloud:users:184406006/sounds.rss",
    artwork: "https://i1.sndcdn.com/avatars-000211596219-qoju8m-original.jpg",
    category: ["News"],
    oldPaths: [],
    lastEpisode: "2020-03-09",
    apps: [{ name: "Apple Podcasts", url: "https://podcasts.apple.com/us/podcast/id1094375808" }],
  },
];

export const podcastShow = (slug: string) => PODCAST_SHOWS.find((show) => show.slug === slug);
