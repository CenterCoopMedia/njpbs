/** Editorial discovery configuration; never changes the Post taxonomy itself. */
export const POSTS_BROWSE_ICONS = ["ballot", "heart", "train", "leaf", "play", "pin"] as const;
export type PostsBrowseIcon = (typeof POSTS_BROWSE_ICONS)[number];
export interface PostsBrowseTerm {
  readonly filter: "category" | "tag";
  readonly value: string;
}
export interface PostsBrowseGroup {
  readonly id: string;
  readonly label: string;
  readonly icon: PostsBrowseIcon;
  readonly terms: readonly PostsBrowseTerm[];
  /** Use the latest matching published Post's image; no new media publication. */
  readonly cover?: PostsBrowseTerm;
}
export const POST_ARCHIVE_SECTIONS = ["browse", "bylines", "posts"] as const;
export type PostArchiveSection = (typeof POST_ARCHIVE_SECTIONS)[number];
export interface PostArchiveLayout {
  readonly sections: readonly PostArchiveSection[];
  readonly columns: 1 | 2;
}
export const DEFAULT_POST_ARCHIVE_LAYOUT: PostArchiveLayout = { sections: ["posts"], columns: 1 };
export interface PostsBrowseConfig {
  readonly groups: readonly PostsBrowseGroup[];
  readonly archiveLayout?: PostArchiveLayout;
}
export const postsBrowseTermKey = (term: PostsBrowseTerm): string => JSON.stringify([term.filter, term.value]);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.trim() === value &&
  value.length > 0 &&
  new TextEncoder().encode(value).length <= max &&
  !/[\u0000-\u001f\u007f]/.test(value);
export function validPostsBrowseTerm(value: unknown): value is PostsBrowseTerm {
  return (
    object(value) &&
    Object.keys(value).length === 2 &&
    (value.filter === "category" || value.filter === "tag") &&
    text(value.value, 200) &&
    !/^format:/i.test(value.value)
  );
}
export function validatePostsBrowse(value: unknown): string | null {
  if (
    !object(value) ||
    Object.keys(value).some((key) => key !== "groups" && key !== "archiveLayout") ||
    !Array.isArray(value.groups) ||
    value.groups.length > 8
  )
    return "Posts browsing needs at most eight groups.";
  const layout = value.archiveLayout;
  if (
    layout !== undefined &&
    (!object(layout) ||
      Object.keys(layout).length !== 2 ||
      (layout.columns !== 1 && layout.columns !== 2) ||
      !Array.isArray(layout.sections) ||
      layout.sections.length > POST_ARCHIVE_SECTIONS.length ||
      !layout.sections.includes("posts") ||
      layout.sections.some((section) => !POST_ARCHIVE_SECTIONS.includes(section)) ||
      new Set(layout.sections).size !== layout.sections.length)
  ) {
    return "Choose one or two columns and include matching Posts once in the archive sections.";
  }
  const ids = new Set<string>(),
    terms = new Set<string>();
  let total = 0;
  for (const group of value.groups) {
    if (
      !object(group) ||
      Object.keys(group).some((key) => !["id", "label", "icon", "terms", "cover"].includes(key)) ||
      !text(group.id, 64) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(group.id) ||
      ids.has(group.id) ||
      group.id === "unassigned-subjects"
    )
      return "Each Posts browsing group needs a unique id.";
    ids.add(group.id);
    if (!text(group.label, 80) || !POSTS_BROWSE_ICONS.includes(group.icon as PostsBrowseIcon))
      return "Each Posts browsing group needs a name and an available icon.";
    if (!Array.isArray(group.terms) || group.terms.length > 300)
      return "A Posts browsing group can contain at most 300 subjects.";
    for (const term of group.terms) {
      if (!validPostsBrowseTerm(term)) return "Choose an exact category or topic for every subject.";
      const key = postsBrowseTermKey(term);
      if (terms.has(key)) return "A subject can belong to only one Posts browsing group.";
      terms.add(key);
    }
    total += group.terms.length;
    if (
      group.cover !== undefined &&
      (!validPostsBrowseTerm(group.cover) ||
        !group.terms.some(
          (term) => postsBrowseTermKey(term as PostsBrowseTerm) === postsBrowseTermKey(group.cover as PostsBrowseTerm),
        ))
    )
      return "Choose a cover subject that belongs to its group.";
  }
  return total > 600 ? "Posts browsing can arrange at most 600 subjects; other subjects remain searchable." : null;
}

// Initial editorial arrangement, audited from the published Posts on Nov. 4,
// 2026. A published Boardwalk arrangement replaces this fallback, including an
// explicitly empty group list. New terms always remain in the full directory.
export const DEFAULT_POSTS_BROWSE: PostsBrowseConfig = {
  groups: [
    {
      id: "elections",
      label: "Elections & government",
      icon: "ballot",
      cover: { filter: "category", value: "Politics" },
      terms: [
        { filter: "category", value: "elections" },
        { filter: "category", value: "Elections" },
        { filter: "category", value: "nj decides 2026" },
        { filter: "category", value: "NJ Decides 2026" },
        { filter: "category", value: "politics" },
        { filter: "category", value: "Politics" },
        { filter: "tag", value: "11th congressional district" },
        { filter: "tag", value: "11th district" },
        { filter: "tag", value: "2026 MIDTERMS" },
        { filter: "tag", value: "2ND CONGRESSIONAL DISTRICT" },
        { filter: "tag", value: "7TH CONGRESSIONAL DISTRICT" },
        { filter: "tag", value: "ASSEMBLY SPEAKER CRAIG COUGHLIN" },
        { filter: "tag", value: "CAMPAIGN FINANCE" },
        { filter: "tag", value: "CD7" },
        { filter: "tag", value: "CIVICS" },
        { filter: "tag", value: "congress" },
        { filter: "tag", value: "CONGRESSIONAL POLITICS" },
        { filter: "tag", value: "democrats" },
        { filter: "tag", value: "Department of Homeland Security" },
        { filter: "tag", value: "early voting" },
        { filter: "tag", value: "election" },
        { filter: "tag", value: "election day" },
        { filter: "tag", value: "election security" },
        { filter: "tag", value: "elections" },
        { filter: "tag", value: "elections 2026" },
        { filter: "tag", value: "FEC" },
        { filter: "tag", value: "FEDERAL ELECTION COMMISSION" },
        { filter: "tag", value: "gop chair" },
        { filter: "tag", value: "government" },
        { filter: "tag", value: "midterm election" },
        { filter: "tag", value: "midterm elections" },
        { filter: "tag", value: "midterms" },
        { filter: "tag", value: "NJ ASSEMBLY" },
        { filter: "tag", value: "nj decides" },
        { filter: "tag", value: "nj decides 2026" },
        { filter: "tag", value: "nj decides 26" },
        { filter: "tag", value: "nj elections" },
        { filter: "tag", value: "NJ INVESTMENT COUNCIL" },
        { filter: "tag", value: "NJ PENSION" },
        { filter: "tag", value: "NJ PENSION FUND" },
        { filter: "tag", value: "nj-02" },
        { filter: "tag", value: "nj-07" },
        { filter: "tag", value: "politics" },
        { filter: "tag", value: "republicans" },
        { filter: "tag", value: "SECOND CONGRESSIONAL DISTRICT" },
        { filter: "tag", value: "SUPER PAC" },
        { filter: "tag", value: "votes" },
        { filter: "tag", value: "voting" },
        { filter: "tag", value: "YOUNG VOTERS" },
        { filter: "tag", value: "YOUTH VOTING" },
      ],
    },
    {
      id: "health",
      label: "Health & education",
      icon: "heart",
      cover: { filter: "tag", value: "Health Care" },
      terms: [
        { filter: "category", value: "Child Care" },
        { filter: "category", value: "education" },
        { filter: "category", value: "Education" },
        { filter: "category", value: "Health Care" },
        { filter: "category", value: "Healthcare" },
        { filter: "tag", value: "45-DAY RULE" },
        { filter: "tag", value: "ACA" },
        { filter: "tag", value: "affordable care act" },
        { filter: "tag", value: "blood clots" },
        { filter: "tag", value: "child care costs" },
        { filter: "tag", value: "cornell" },
        { filter: "tag", value: "deep vein thrombosis" },
        { filter: "tag", value: "DEPRESSION" },
        { filter: "tag", value: "DUE PROCESS" },
        { filter: "tag", value: "education" },
        { filter: "tag", value: "group homes" },
        { filter: "tag", value: "health care" },
        { filter: "tag", value: "Health Care" },
        { filter: "tag", value: "health insurance" },
        { filter: "tag", value: "IDEA" },
        { filter: "tag", value: "measles" },
        { filter: "tag", value: "MENTAL HEALTH" },
        { filter: "tag", value: "MENTAL HEALTH PARITY" },
        { filter: "tag", value: "NEW JERSEY EDUCATION ASSOCIATION" },
        { filter: "tag", value: "NJ PUBLIC SCHOOLS" },
        { filter: "tag", value: "nj schools" },
        { filter: "tag", value: "NJEA" },
        { filter: "tag", value: "nursing shortage" },
        { filter: "tag", value: "Obamacare" },
        { filter: "tag", value: "opioid settlement funds" },
        { filter: "tag", value: "PLAINFIELD HIGH SCHOOL" },
        { filter: "tag", value: "premiums" },
        { filter: "tag", value: "princeton" },
        { filter: "tag", value: "rutgers" },
        { filter: "tag", value: "school" },
        { filter: "tag", value: "schools" },
        { filter: "tag", value: "SEHBP" },
        { filter: "tag", value: "SPECIAL EDUCATION" },
        { filter: "tag", value: "title ix" },
      ],
    },
    {
      id: "money",
      label: "Money & transportation",
      icon: "train",
      cover: { filter: "tag", value: "nj transit" },
      terms: [
        { filter: "category", value: "affordability" },
        { filter: "category", value: "budget" },
        { filter: "category", value: "commuting" },
        { filter: "category", value: "Personal Finance" },
        { filter: "category", value: "Transportation" },
        { filter: "tag", value: "affordability" },
        { filter: "tag", value: "ANCHOR" },
        { filter: "tag", value: "ANCHOR APPLICATION DEADLINE" },
        { filter: "tag", value: "anchor benefits" },
        { filter: "tag", value: "anchor program" },
        { filter: "tag", value: "buses" },
        { filter: "tag", value: "COMMUTER" },
        { filter: "tag", value: "COMMUTER TAX CREDIT" },
        { filter: "tag", value: "commuting" },
        { filter: "tag", value: "CONGESTION PRICING" },
        { filter: "tag", value: "economy" },
        { filter: "tag", value: "GAS PRICES" },
        { filter: "tag", value: "gas tax" },
        { filter: "tag", value: "inflation" },
        { filter: "tag", value: "kris kolluri" },
        { filter: "tag", value: "nj anchor benefits" },
        { filter: "tag", value: "nj transit" },
        { filter: "tag", value: "NJ TRANSIT" },
        { filter: "tag", value: "njt" },
        { filter: "tag", value: "njtransit" },
        { filter: "tag", value: "property taxes" },
        { filter: "tag", value: "roundabout" },
        { filter: "tag", value: "RPA" },
        { filter: "tag", value: "SENIOR FREEZE" },
        { filter: "tag", value: "STAY NJ" },
        { filter: "tag", value: "tax collections" },
        { filter: "tag", value: "taxes" },
        { filter: "tag", value: "trains" },
        { filter: "tag", value: "transportation trust fund" },
        { filter: "tag", value: "treasury" },
      ],
    },
    {
      id: "environment",
      label: "Environment & technology",
      icon: "leaf",
      cover: { filter: "tag", value: "forever chemicals" },
      terms: [
        { filter: "category", value: "AI" },
        { filter: "category", value: "Data Centers" },
        { filter: "category", value: "Energy & Environment" },
        { filter: "category", value: "Science & Technology" },
        { filter: "tag", value: "ai" },
        { filter: "tag", value: "ai law" },
        { filter: "tag", value: "artificial intelligence" },
        { filter: "tag", value: "black bears" },
        { filter: "tag", value: "CHEMOURS" },
        { filter: "tag", value: "CIVIL LIABILITY" },
        { filter: "tag", value: "climate" },
        { filter: "tag", value: "data center" },
        { filter: "tag", value: "data center spill" },
        { filter: "tag", value: "data centers" },
        { filter: "tag", value: "DATA CENTERS" },
        { filter: "tag", value: "DUPONT" },
        { filter: "tag", value: "environment" },
        { filter: "tag", value: "FOREVER CHAMICALS" },
        { filter: "tag", value: "forever chemicals" },
        { filter: "tag", value: "hunting" },
        { filter: "tag", value: "hurricane" },
        { filter: "tag", value: "nj data centers" },
        { filter: "tag", value: "NJ DATA CENTERS" },
        { filter: "tag", value: "PFAS" },
        { filter: "tag", value: "surveillance" },
      ],
    },
    {
      id: "station",
      label: "NJ PBS & culture",
      icon: "play",
      cover: { filter: "tag", value: "montclair film festival" },
      terms: [
        { filter: "category", value: "announcement" },
        { filter: "category", value: "announcements" },
        { filter: "category", value: "Data Hub" },
        { filter: "category", value: "news" },
        { filter: "category", value: "nj pbs news" },
        { filter: "category", value: "programming" },
        { filter: "category", value: "Programming" },
        { filter: "category", value: "station news" },
        { filter: "tag", value: "announcement" },
        { filter: "tag", value: "blog" },
        { filter: "tag", value: "data visualization" },
        { filter: "tag", value: "eagles" },
        { filter: "tag", value: "ethics and standards" },
        { filter: "tag", value: "flourish" },
        { filter: "tag", value: "full episodes" },
        { filter: "tag", value: "lgbtq" },
        { filter: "tag", value: "map" },
        { filter: "tag", value: "montclair film festival" },
        { filter: "tag", value: "new hire" },
        { filter: "tag", value: "new jersey" },
        { filter: "tag", value: "news" },
        { filter: "tag", value: "News" },
        { filter: "tag", value: "nj" },
        { filter: "tag", value: "nj news" },
        { filter: "tag", value: "nj pbs" },
        { filter: "tag", value: "nj pbs news" },
        { filter: "tag", value: "nj pbs news with rob nelson" },
        { filter: "tag", value: "Philadelphia Eagles" },
        { filter: "tag", value: "pope leo" },
        { filter: "tag", value: "pride" },
        { filter: "tag", value: "staff" },
        { filter: "tag", value: "station news" },
        { filter: "tag", value: "transgender" },
      ],
    },
    {
      id: "people",
      label: "People & places",
      icon: "pin",
      cover: { filter: "tag", value: "delaney hall" },
      terms: [
        { filter: "category", value: "immigration" },
        { filter: "category", value: "Immigration" },
        { filter: "tag", value: "ac" },
        { filter: "tag", value: "alan dietzek" },
        { filter: "tag", value: "Analilia Mejia" },
        { filter: "tag", value: "anthony bucco" },
        { filter: "tag", value: "asha mckenzie" },
        { filter: "tag", value: "ashley koning" },
        { filter: "tag", value: "atlantic city" },
        { filter: "tag", value: "BILL BRADLEY" },
        { filter: "tag", value: "booker" },
        { filter: "tag", value: "brent johnson" },
        { filter: "tag", value: "cape may" },
        { filter: "tag", value: "christine hanlon" },
        { filter: "tag", value: "christine todd whitman" },
        { filter: "tag", value: "dale caldwell" },
        { filter: "tag", value: "david wildstein" },
        { filter: "tag", value: "delaney" },
        { filter: "tag", value: "delaney hall" },
        { filter: "tag", value: "Delaney Hall" },
        { filter: "tag", value: "DOUG O'MALLEY" },
        { filter: "tag", value: "Gabriela Soto" },
        { filter: "tag", value: "GEO Group" },
        { filter: "tag", value: "george norcross" },
        { filter: "tag", value: "GOV. MIKIE SHERRILL" },
        { filter: "tag", value: "ice" },
        { filter: "tag", value: "ICE" },
        { filter: "tag", value: "ICE Out of New Jersey" },
        { filter: "tag", value: "immigration" },
        { filter: "tag", value: "INDEPENDENT EXPENDITURES" },
        { filter: "tag", value: "jalen hurts" },
        { filter: "tag", value: "JAYNEE LAVECCHIA" },
        { filter: "tag", value: "JEFF VAN DREW" },
        { filter: "tag", value: "Joe Hathaway" },
        { filter: "tag", value: "joe martucci" },
        { filter: "tag", value: "JOHN FETTERMAN" },
        { filter: "tag", value: "john reitmeyer" },
        { filter: "tag", value: "martin soto" },
        { filter: "tag", value: "Martin Soto" },
        { filter: "tag", value: "mikie sherrill" },
        { filter: "tag", value: "Montclair" },
        { filter: "tag", value: "Nellie Pou" },
        { filter: "tag", value: "newark" },
        { filter: "tag", value: "norcross" },
        { filter: "tag", value: "polling" },
        { filter: "tag", value: "rachel maddow" },
        { filter: "tag", value: "rebecca bennett" },
        { filter: "tag", value: "REBECCA BENNETT" },
        { filter: "tag", value: "rob nelson" },
        { filter: "tag", value: "robert kim" },
        { filter: "tag", value: "ROBERT LAUMBACH" },
        { filter: "tag", value: "Roxbury" },
        { filter: "tag", value: "Roxbury warehouse" },
        { filter: "tag", value: "secaucus" },
        { filter: "tag", value: "senior living" },
        { filter: "tag", value: "south jersey" },
        { filter: "tag", value: "THOMAS KEAN JR." },
        { filter: "tag", value: "tom hall" },
        { filter: "tag", value: "tom kean jr" },
        { filter: "tag", value: "TOM KEAN JR." },
        { filter: "tag", value: "trenton" },
        { filter: "tag", value: "trump plaza" },
        { filter: "tag", value: "TURNOUT PROJECT" },
        { filter: "tag", value: "WESLEYAN MEDIA PROJECT" },
        { filter: "tag", value: "ZACH MULLOCK" },
        { filter: "tag", value: "zack mullock" },
      ],
    },
  ],
};
