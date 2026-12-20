// A lane is data, not a class hierarchy. Adding a second lane should mean writing another
// object literal here — never editing the validator. If this file starts to feel like a
// framework, that is the signal to stop (V2 handoff, open question 3).
//
// A lane describes a BUNDLE: the episode facts it is about, plus one or more events that will
// be published together. Events are independent writing (a note announces, an article carries
// the bonus material), can be included or excluded individually, and may reference each other
// — which is why a bundle is built in order rather than looped over.

import { naddrsIn } from "./naddr";

export interface LaneField {
  key: string;
  label: string;
  kind: "text" | "url" | "uuid" | "longtext" | "lines";
  /** Example text shown in the empty input — says what kind of thing belongs here. */
  placeholder?: string;
  required: boolean;
  maxLength?: number;
  hint?: string;
  /**
   * For a `lines` field: commas also separate values (topics), where people type them naturally.
   * Left off image URLs, where a comma is a legal part of the URL.
   */
  commas?: boolean;
}

export interface LaneTag {
  tag: string;
  /** One of: template (with {field}), field, const, or addressOf another event. */
  template?: string;
  field?: string;
  const?: string;
  /** Address of another event in the bundle, e.g. "article" → "30023:<pubkey>:<d>". */
  addressOf?: string;
  /** Extra tag elements after the value, e.g. the URL on a NIP-73 `i` tag. */
  extra?: (string | { field: string })[];
  required: boolean;
  /** Depends on the episode: skipped when this event is not attached to the show. */
  episode?: boolean;
  /**
   * The mirror of `episode`: emitted only when the event is NOT attached to the show.
   *
   * An addressable event always needs a `d`, and an article that is not an episode's bonus material
   * cannot borrow the episode's — it would take a key belonging to something else. So the two rules
   * are one tag with two sources: the episode guid when there is one, the article's own key when
   * there is not.
   */
  detached?: boolean;
  because?: string;
  /** The same tag in English, for the compose screen. */
  plain?: string;
  /**
   * For a NIP-73 `i` tag: the type half of the pair. NIP-73 defines an external content id as
   * `i` (the id) plus `k` (what kind of id it is), so a client can filter on the type without
   * parsing the string. Emitted in the same breath as the `i` it belongs to, never separately.
   */
  externalType?: string;
  /**
   * Emit one tag per non-empty line of the field (images, categories). The value comes from
   * `field` or `template`, and each line becomes its own tag.
   */
  repeat?: boolean;
  /** Only emitted when this toggle is on for the event (e.g. "shopstr"). */
  when?: string;
  /** Emit the publish time (unix seconds) — NIP-23's `published_at`. */
  atPublish?: boolean;
  /**
   * Append the value to the event's body on its own line instead of emitting a tag.
   *
   * A tag is only read by clients that know it. A note's context has to survive clients that read
   * nothing but the text — Primal and Amethyst draw no episode from an `i` tag, and a link in the
   * body is the one thing they all preview. So a rule can put its value where a reader will see
   * it. Same shape as a tag rule on purpose: the gating (`when`, `episode`, `required`), the error
   * path and the summary all come for free.
   */
  bodyLine?: boolean;
  /**
   * For a `bodyLine` rule: the field to use when this rule's own value is blank. A feed with no
   * episode page still has an audio URL, and an audio player beats silence — but it is a worse
   * result, so the summary names whichever URL actually went in.
   */
  fallbackField?: string;
}

/**
 * A named switch on one event. Tags and body rules are gated on these through `when`.
 *
 * A switch absent from a draft is not off: `prepareBundle` reads it as this default, so a bundle
 * written before the switch existed keeps the behaviour it was written with.
 */
export interface LaneToggle {
  id: string;
  label: string;
  defaultOn: boolean;
  hint?: string;
}

export interface EventReference {
  /** Event id in this lane that gets referenced. */
  target: string;
  /** Switch label, e.g. "shows with the article" — what a reader sees, not a verb. */
  label: string;
  defaultOn: boolean;
  tag: "a" | "e";
}

export interface LaneEvent {
  id: string;
  kind: number;
  label: string;
  description: string;
  defaultOn: boolean;
  /** Build order: lower is signed first (a referenced event must exist first). */
  order: number;
  /** Default for "attached to the show". */
  attachDefault: boolean;
  fields: LaneField[];
  tags: LaneTag[];
  reference?: EventReference;
  /** Named switches that gate tag and body rules via `when`. */
  toggles?: LaneToggle[];
}

export interface Lane {
  id: string;
  title: string;
  conventionsVersion: number;
  /** Facts about the episode, shared by every event in the bundle. */
  context: LaneField[];
  events: LaneEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const episodeContext: LaneField[] = [
  {
    key: "podcastGuid",
    label: "Podcast GUID",
    kind: "uuid",
    required: true,
    hint: "The show's id from the RSS feed — set once, never changes",
  },
  {
    key: "itemGuid",
    label: "Episode GUID",
    kind: "uuid",
    required: true,
    hint: "This episode's id from the feed — it is how comments find the episode",
  },
  {
    key: "audioUrl",
    label: "Audio URL",
    kind: "url",
    required: true,
    hint: "Existing hosted MP3. No upload in V1.",
  },
  {
    key: "episodeLink",
    label: "Episode page",
    kind: "url",
    required: false,
    hint: "the episode's own page, filled in when you pick an episode from the feed — a client draws its preview card from this page, so a note without it reads as bare text",
  },
];

/** Tags every attached event needs to be findable as part of the show. */
const episodeTags: LaneTag[] = [
  {
    tag: "i",
    template: "podcast:guid:{podcastGuid}",
    externalType: "podcast:guid",
    required: true,
    episode: true,
    because: "NIP-73 `i` is the spine — without it this is not attached to your podcast",
    plain: "attached to your podcast {podcastGuid}",
  },
  {
    tag: "i",
    template: "podcast:item:guid:{itemGuid}",
    externalType: "podcast:item:guid",
    // NIP-73's optional URL hint: "to redirect people to a website if the client isn't opinionated
    // about how to interpret the id". Omitted when there is no episode page.
    extra: [{ field: "episodeLink" }],
    required: true,
    episode: true,
    because: "the episode-level id is what Fountain and friends match a comment to",
    plain: "attached to this episode {itemGuid}",
  },
  {
    tag: "r",
    template: "{audioUrl}",
    required: false,
    episode: true,
    // It used to say "links the audio at {audioUrl}", which was a promise nothing kept: no client
    // in this person's hands draws an `r` tag. The tag is worth keeping for indexers; the sentence
    // must not claim a reader sees a link.
    plain: "records the audio address {audioUrl} as an `r` tag, which clients do not draw on",
  },
];

/**
 * NIP-89's client tag, and the switch that gives it away.
 *
 * Two fields. The third is the address of a kind 31990 handler announcement and is V1.1, once
 * there is one to point at; until then a two-field tag is what the spec defines.
 *
 * What it proves is worth being exact about, because the sentence around it will be read as
 * stronger than it is: the tag is authored by the signer, inside their own signed event. It says
 * which tool they used, by their own word. Anyone can type it. It is not an attestation by the
 * software, and it cannot reach anything already published — kind 1 is immutable and the notes
 * that went out before this existed stay as they are.
 */
const clientTag: LaneTag = {
  tag: "client",
  const: "Rolling Papers",
  required: false,
  when: "client",
  plain: "says it went out through Rolling Papers",
};

export const podcastEpisode: Lane = {
  id: "podcast-episode",
  title: "Podcast episode",
  // v4: the note can carry a picture. v3 carried the episode page in the body and the URL hint on
  // the episode `i` tag; v4 adds the one thing that draws in the client which previews nothing
  // else. What a note contains changed, so the number did.
  conventionsVersion: 4,
  context: episodeContext,
  events: [
    {
      id: "article",
      kind: 30023,
      label: "Article",
      description: "Long-form show notes or bonus material. Addressable, so a later fix is a revision.",
      defaultOn: true,
      order: 10,
      attachDefault: true,
      fields: [
        { key: "title", label: "Article title", kind: "text", required: true, maxLength: 120 },
        {
          key: "summary",
          label: "Summary",
          kind: "text",
          required: false,
          maxLength: 200,
          placeholder: "One line under the title: what this episode is about",
          hint: "clients show this in article lists and link previews instead of truncating your body",
        },
        {
          key: "image",
          label: "Picture",
          kind: "url",
          required: false,
          placeholder: "https://…/cover.jpg",
          // NIP-23 lists `image` as "a URL pointing to an image to be shown along with the title",
          // and that tag is what a client draws as the card in a timeline. A URL, never an upload:
          // the app stays an outbox and whatever hosts the file already serves it.
          hint: "a URL to any hosted image — the card a client shows with the title",
        },
        { key: "body", label: "Article body", kind: "longtext", required: true },
        {
          key: "topics",
          label: "Topics (optional — separate with commas or new lines)",
          kind: "lines",
          required: false,
          commas: true,
          placeholder: "diy, cassette, field-recording",
          hint: "separate with commas or new lines, lowercase, no # — three to six specific ones beat a dozen broad ones",
        },
        {
          key: "revisionKey",
          label: "Revision key",
          kind: "text",
          required: false,
          placeholder: "left empty, it is taken from the title",
          // Only used when the article is not attached to an episode: there is no guid to borrow, and
          // the `d` still has to be stable across rewrites. Shown rather than hidden because a title
          // change is the thing that would otherwise fork the article in two.
          hint:
            "the article's permanent identity — publishing again with the same key rewrites this article instead of making a second one",
        },
      ],
      tags: [
        {
          tag: "d",
          template: "episode:{itemGuid}",
          episode: true,
          required: true,
          because: "addressable content needs a `d` so a fix is a revision, not a duplicate",
          plain: "revision key: {itemGuid}",
        },
        {
          tag: "d",
          template: "{revisionKey}",
          detached: true,
          required: true,
          because: "addressable content needs a `d` so a fix is a revision, not a duplicate",
          plain: "revision key: {revisionKey}",
        },
        { tag: "title", field: "title", required: true, plain: "titled “{title}”" },
        { tag: "summary", field: "summary", required: false, plain: "summarised “{summary}”" },
        { tag: "image", field: "image", required: false, plain: "shows {image} as the article's picture" },
        { tag: "t", field: "topics", repeat: true, required: false, plain: "topics: {topics}" },
        { tag: "published_at", atPublish: true, required: false, plain: "published date stamped at first publish" },
        ...episodeTags,
        clientTag,
      ],
    },
    {
      id: "note",
      kind: 1,
      label: "Note",
      description: "The thing people see in their timeline. Short, and what a client will render first.",
      defaultOn: true,
      order: 20,
      attachDefault: true,
      fields: [
        { key: "body", label: "Note", kind: "longtext", required: true, maxLength: 1200 },
        {
          key: "image",
          label: "Picture",
          kind: "url",
          required: false,
          placeholder: "https://…/cover.jpg",
          // A URL, never an upload: the app stays an outbox, and the host already serves this file.
          // The hint says why it is here at all, because "a picture field on a note" is not obvious
          // to someone who has not tried to make a link look like something in a comment.
          hint:
            "a URL to any hosted image — no upload. Picking an episode fills in its artwork; clear it for a note meant as a reply. A note that links an article already shows that article's picture, so filling this draws it twice.",
        },
        {
          key: "topics",
          label: "Topics (optional — separate with commas or new lines)",
          kind: "lines",
          required: false,
          commas: true,
          placeholder: "diy, cassette",
          hint: "separate with commas or new lines, lowercase, no # — keep it to a handful",
        },
      ],
      reference: { target: "article", label: "shows with the article", defaultOn: false, tag: "a" },
      // The switch exists because the link is not free: it is text, and it sits under the sentence
      // in every client, Fountain's comment view included. Default on, because a note that only
      // makes sense to a podcast client looks like the author talking to themselves everywhere
      // else. Off is the shape of every note published before 2026-12-15, kept reachable on
      // purpose.
      toggles: [
        {
          id: "link-in-note",
          label: "presents as a comment on the episode",
          defaultOn: true,
          hint:
            "On: the note carries the episode's page, so a timeline draws a card above your text and Fountain files it under the episode. Off is Spooky Mode: the note reads as a standalone post, while Fountain still files it under the episode.",
        },
      ],
      tags: [
        { tag: "t", field: "topics", repeat: true, required: false, plain: "topics: {topics}" },
        ...episodeTags,
        clientTag,
        // The picture goes before the page link for the reason a caption goes under a photograph:
        // the reader sees what the thing is, then where to go. Both are body lines, so neither is
        // a tag a client has to understand — a bare image URL is folded into media by clients that
        // implement nothing at all (see the evidence log, Check 3 and 4).
        {
          tag: "image",
          template: "{image}",
          bodyLine: true,
          required: false,
          plain: "shows {image} as a picture in the note",
        },
        {
          tag: "link",
          template: "{episodeLink}",
          fallbackField: "audioUrl",
          bodyLine: true,
          when: "link-in-note",
          episode: true,
          required: false,
          plain: "puts {link} in the note, so a client that ignores podcast ids still shows a card",
        },
      ],
    },
  ],
};

export type Draft = Record<string, string>;

export interface EventDraft {
  enabled: boolean;
  /** Attached to the show (emits the `i` tags). */
  attach: boolean;
  /** Link to the referenced event, when the lane event offers one. */
  reference?: boolean;
  /** Named switches (e.g. shopstr) that tags can be gated on. */
  toggles?: Record<string, boolean>;
  fields: Draft;
}

export interface BundleDraft {
  context: Draft;
  events: Record<string, EventDraft>;
}

export interface FieldError {
  /** Field key, an event id, a tag name, or "bundle". */
  where: string;
  message: string;
  /** Which event the error belongs to, when it is event-scoped. */
  event?: string;
}

export interface BuiltEvent {
  id: string;
  kind: number;
  label: string;
  enabled: boolean;
  attach: boolean;
  tags: string[][];
  /** The tags in English, one line each. */
  summary: string[];
  content: string;
  errors: FieldError[];
}

/** Field kinds the generic checker cannot express; keyed by lane field key. */
const fieldChecks: Record<string, (value: string) => string | null> = {
  price: (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return "Price must be a positive number (no currency symbol)";
    return null;
  },
  currency: (value) => (/^[a-zA-Z]{3,5}$/.test(value) ? null : "Currency should be a short code, e.g. USD or BTC"),
  images: (value) => {
    const lines = value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return "At least one image URL is required";
    const bad = lines.filter((l) => !/^https?:\/\//i.test(l));
    return bad.length ? `Image URLs must start with http(s): ${bad[0].slice(0, 40)}` : null;
  },
};

/**
 * The values of a `lines` field. Topics take commas as well as new lines — that is what a person
 * types there — while image URLs keep commas, because a comma is a legal part of the URL.
 */
function lineValues(commas: boolean, raw: string): string[] {
  return raw
    .split(commas ? /[\r\n,]+/ : /\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

function checkFields(fields: LaneField[], draft: Draft, eventId?: string): FieldError[] {
  const errors: FieldError[] = [];
  for (const field of fields) {
    const raw = draft[field.key];
    const value = typeof raw === "string" ? raw.trim() : "";

    if (!value) {
      if (field.required)
        errors.push({ where: field.key, event: eventId, message: `${field.label} is required` });
      continue;
    }

    if (field.maxLength && value.length > field.maxLength) {
      errors.push({
        where: field.key,
        event: eventId,
        message: `${field.label} is ${value.length} characters; the limit is ${field.maxLength}`,
      });
    }

    if (field.kind === "uuid" && !UUID.test(value)) {
      errors.push({
        where: field.key,
        event: eventId,
        message: `${field.label} is not a UUID (looks like ${value.slice(0, 12)}…). Podcasting 2.0 GUIDs are UUIDs.`,
      });
    }

    const custom = fieldChecks[field.key]?.(value);
    if (custom) {
      errors.push({ where: field.key, event: eventId, message: custom });
      continue;
    }

    if (field.kind === "url") {
      try {
        const url = new URL(value);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("scheme");
      } catch {
        errors.push({ where: field.key, event: eventId, message: `${field.label} must be an http(s) URL` });
      }
    }
  }
  return errors;
}

/** Fields for an event, with context values available to tag templates. */
function merged(context: Draft, event: EventDraft): Draft {
  return { ...context, ...event.fields };
}

/** The address of an addressable event: kind:pubkey:d. */
export function addressOf(kind: number, pubkeyHex: string, dTag: string): string {
  return `${kind}:${pubkeyHex}:${dTag}`;
}

/**
 * A stable revision key from a title, for an addressable event that is not tied to an episode.
 *
 * It exists so that a second publish with the same title replaces the same article instead of
 * making a second one: `d` is the identity, and an identity that changes with every edit is not
 * one. Titles differing only in punctuation or case therefore land on the same key, which is the
 * behaviour a person means when they rewrite a headline.
 */
export function revisionKeyFrom(title: string): string {
  const key = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return key || "article";
}

export interface Bundle {
  ok: boolean;
  errors: FieldError[];
  /** Valid but worth mentioning — e.g. too many topics for discovery to favour. */
  warnings: FieldError[];
  /** In build order, enabled events first. */
  events: BuiltEvent[];
  /** True when nothing but the episode facts would be published. */
  empty: boolean;
}

/**
 * Validate a bundle and render every event's tags. `pubkeyHex` is the publisher, needed only
 * so a note can carry the article's address.
 */
/**
 * The bundle with the standing "made with Rolling Papers" setting applied to every event's switches.
 *
 * The client tag is a setting, not a per-post choice, so it is decided here at prepare time rather
 * than stored in a draft: a draft that recorded it would be a fact about that draft, and the first
 * time the setting was flipped every saved one would disagree with it. The copy is deliberate — the
 * caller keeps the draft it loaded, and nothing writes the switch back into it.
 *
 * Both values are injected, not just `true`: a draft saved while the setting was on carries
 * `client: false` here the moment it is turned off, which is what makes the stored value irrelevant.
 */
export function withMadeWith(bundle: BundleDraft, on: boolean): BundleDraft {
  return {
    ...bundle,
    events: Object.fromEntries(
      Object.entries(bundle.events).map(([id, event]) => [
        id,
        { ...event, toggles: { ...(event.toggles ?? {}), client: on } },
      ]),
    ),
  };
}

export function prepareBundle(
  lane: Lane,
  bundle: BundleDraft,
  pubkeyHex: string,
  /** Unix seconds used for `published_at`; injectable so tests are deterministic. */
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Bundle {
  // The episode facts are only required when something is actually attached to the show. A note
  // published through this app without a podcast is a plain kind 1 — someone who likes the
  // workflow and has no show at all — and demanding a GUID and an audio URL for it was a form
  // rule with nothing behind it. Allowed deliberately, 2026-12-14. What is typed is still checked: a GUID
  // that is not a UUID is refused whether or not anything is attached.
  const attachesToShow = lane.events.some((spec) => {
    const draft = bundle.events[spec.id];
    const enabled = draft?.enabled ?? spec.defaultOn;
    const attach = draft?.attach ?? spec.attachDefault;
    return enabled && attach;
  });
  const contextFields = attachesToShow
    ? lane.context
    : lane.context.map((field) => ({ ...field, required: false }));

  const errors: FieldError[] = [...checkFields(contextFields, bundle.context)];
  const warnings: FieldError[] = [];

  // More tags is not better: a long topic list reads as tagging for reach.
  for (const spec of lane.events) {
    const draft = bundle.events[spec.id];
    if (!draft?.enabled) continue;
    for (const field of spec.fields) {
      if (field.kind !== "lines") continue;
      const count = lineValues(field.commas === true, draft.fields[field.key] ?? "").length;
      if (count > 5) {
        // The label now carries parentheticals ("Topics (optional — …)"); the sentence wants the noun.
        const noun = field.label.replace(/\s*\(.*$/, "").toLowerCase();
        warnings.push({
          where: field.key,
          event: spec.id,
          message: `${count} ${noun} — more than five reads as tagging for reach, and some clients weigh against it`,
        });
      }
    }
  }

  const events: BuiltEvent[] = [];
  const builtAddresses = new Map<string, string>();
  /** The resolved draft per event (defaults applied, revision key filled), for the post-build checks. */
  const resolvedDrafts = new Map<string, EventDraft>();

  const ordered = [...lane.events].sort((a, b) => a.order - b.order);

  for (const spec of ordered) {
    const given = bundle.events[spec.id] ?? { enabled: spec.defaultOn, attach: spec.attachDefault, fields: {} };
    // A revision key the person left blank is taken from the title, so the `d` of a detached article
    // is stable rather than missing. Resolved into the fields rather than beside them, because every
    // template and every summary line reads the fields — one value, in the place it is used from.
    const fields = { ...given.fields };
    if (spec.fields.some((f) => f.key === "revisionKey") && !fields.revisionKey) {
      fields.revisionKey = revisionKeyFrom(fields.title ?? "");
    }
    const draft = { ...given, fields };
    resolvedDrafts.set(spec.id, draft);
    const values = merged(bundle.context, draft);

    // A switch absent from the draft means "not decided", which is its spec default. Reading it as
    // off would silently drop a behaviour for every bundle that predates the switch — a saved
    // draft, or anything posting a bundle by hand.
    const switches: Record<string, boolean> = Object.fromEntries(
      (spec.toggles ?? []).map((t) => [t.id, draft.toggles?.[t.id] ?? t.defaultOn]),
    );
    // A switch the caller supplies and the lane does not declare is taken as given. That is how a
    // standing setting reaches a rule gated with `when` without the lane carrying a row for it: the
    // lane declares the switches the page offers, and a setting is not one of those. An id no rule
    // names stays inert.
    for (const [id, value] of Object.entries(draft.toggles ?? {})) {
      if (!(id in switches)) switches[id] = value === true;
    }

    const eventErrors: FieldError[] = [];
    if (draft.enabled) {
      eventErrors.push(...checkFields(spec.fields, draft.fields, spec.id));
    }

    const tags: string[][] = [];
    const summary: string[] = [];
    // Values that go into the body instead of a tag, and what each rule actually contributed.
    const bodyLines: string[] = [];
    const bodyLineValues = new Map<LaneTag, string>();

    // NIP-73 pairs `i` with `k`. Pushing both from one rule is what keeps them from ever
    // disagreeing: an `i` without its `k` is invisible to a client that filters by type.
    const pushTag = (tag: string[], rule: LaneTag): void => {
      tags.push(tag);
      if (rule.externalType) tags.push(["k", rule.externalType]);
    };

    if (draft.enabled) {
      for (const rule of spec.tags) {
        if (rule.episode && !draft.attach) continue;
        if (rule.detached && draft.attach) continue;
        if (rule.when && !switches[rule.when]) continue;

        let value: string;
        if (rule.atPublish) {
          value = String(nowSeconds);
        } else if (rule.addressOf) {
          value = builtAddresses.get(rule.addressOf) ?? "";
          if (!value) {
            eventErrors.push({
              where: rule.tag,
              event: spec.id,
              message: `cannot link to ${rule.addressOf} — it is not part of this bundle`,
            });
            continue;
          }
        } else if (rule.const !== undefined) {
          value = rule.const;
        } else if (rule.field !== undefined) {
          value = (values[rule.field] ?? "").trim();
        } else if (rule.template !== undefined) {
          value = rule.template.replace(/\{(\w+)\}/g, (_m, key: string) => (bundle.context[key] ?? draft.fields[key] ?? "").trim());
          if (/\{[^}]*\}/.test(value) || /:\s*$/.test(value)) value = "";
        } else {
          continue;
        }

        // A body line with nothing to say falls back rather than disappearing: a feed with no
        // episode page still has an audio URL, and a player beats a note with no context at all.
        if (!value && rule.bodyLine && rule.fallbackField) {
          value = (values[rule.fallbackField] ?? "").trim();
        }

        // Gated tags (e.g. the marketplace hint) only exist when their switch is on.
        if (rule.when && !switches[rule.when]) continue;

        const extra = (rule.extra ?? []).map((part) =>
          typeof part === "string" ? part : (values[part.field] ?? "").trim(),
        );

        // One tag per line: images, categories.
        if (rule.repeat) {
          const fieldSpec = rule.field !== undefined ? spec.fields.find((f) => f.key === rule.field) : undefined;
          const lines = lineValues(fieldSpec?.commas === true, value);
          if (!lines.length) {
            if (rule.required) {
              eventErrors.push({
                where: rule.tag,
                event: spec.id,
                message: `Missing required \`${rule.tag}\` tag` + (rule.because ? ` — ${rule.because}` : ""),
              });
            }
            continue;
          }
          for (const line of lines) pushTag([rule.tag, line, ...extra.filter(Boolean)], rule);
          continue;
        }

        if (!value) {
          if (rule.required) {
            eventErrors.push({
              where: rule.tag,
              event: spec.id,
              message: `Missing required \`${rule.tag}\` tag` + (rule.because ? ` — ${rule.because}` : ""),
            });
          }
          continue;
        }

        if (rule.bodyLine) {
          bodyLines.push(value);
          bodyLineValues.set(rule, value);
          continue;
        }

        pushTag([rule.tag, value, ...extra.filter(Boolean)], rule);
      }

      // An optional reference to another event in this bundle.
      if (spec.reference && draft.reference) {
        const target = lane.events.find((e) => e.id === spec.reference!.target);
        const targetBundle = bundle.events[spec.reference.target];
        const address = builtAddresses.get(spec.reference.target);
        if (!target || !targetBundle?.enabled || !address) {
          eventErrors.push({
            where: spec.reference.tag,
            event: spec.id,
            // The label is what a reader sees, not a verb: "cannot shows with the article" is what
            // happens when a switch's name is spliced into a sentence, so the message names the
            // event instead.
            message: target
              ? `nothing to point at — the ${target.label.toLowerCase()} is not included`
              : `nothing to point at — ${spec.reference.target} is not included`,
          });
        } else {
          tags.push([spec.reference.tag, address]);
        }
      }

      for (const rule of spec.tags) {
        if (rule.episode && !draft.attach) continue;
        if (rule.detached && draft.attach) continue;
        if (rule.when && !switches[rule.when]) continue;
        // A body line is not a tag: what it actually put in the note is the only honest sentence,
        // and `{link}` is that value rather than a field lookup.
        const bodyValue = rule.bodyLine ? bodyLineValues.get(rule) : undefined;
        if (rule.bodyLine && !bodyValue) continue;
        const source = rule.plain ?? (rule.field ? `{${rule.field}}` : rule.template ?? rule.const ?? "");
        let missing = false;
        const rendered = (bodyValue ? source.replace(/\{link\}/g, bodyValue) : source).replace(/\{(\w+)\}/g, (_m, key: string) => {
          const value = (values[key] ?? bundle.context[key] ?? "").trim();
          if (!value) missing = true;
          return value;
        });
        // A line whose value is blank says nothing useful ("revision key: ") — skip it.
        if (missing || rendered.replace(/[\s:]/g, "") === "") continue;
        summary.push(rendered);
      }
      if (spec.reference && draft.reference && builtAddresses.has(spec.reference.target)) {
        summary.push("links to the article in this bundle");
      }
      // Only meaningful where attachment is a real choice (tags gated on the episode).
      if (!draft.attach && spec.tags.some((t) => t.episode)) {
        summary.push("not attached to the show — this stands on its own");
      }
    }

    const dTag = tags.find((t) => t[0] === "d")?.[1];
    if (dTag) builtAddresses.set(spec.id, addressOf(spec.kind, pubkeyHex, dTag));

    // A link the author already typed into the body is not appended a second time: the same URL
    // twice in one note looks like a mistake, and it is one.
    const body = (draft.fields.body ?? "").trim();
    const appended = bodyLines.filter((line) => !body.includes(line));

    events.push({
      id: spec.id,
      kind: spec.kind,
      label: spec.label,
      enabled: draft.enabled,
      attach: draft.attach,
      tags,
      summary,
      content: [body, ...appended].filter(Boolean).join("\n\n"),
      errors: eventErrors,
    });

    errors.push(...eventErrors);
  }

  // Two traps the form can see before the signer is asked for anything: a note whose link names a
  // different revision key than the article will publish under, and a picture drawn twice.
  const article = events.find((e) => e.id === "article");
  const note = events.find((e) => e.id === "note");
  const articleDraft = resolvedDrafts.get("article");
  const noteDraft = resolvedDrafts.get("note");
  if (article?.enabled && note?.enabled && articleDraft && noteDraft) {
    const articleD = article.tags.find((t) => t[0] === "d")?.[1] ?? "";
    const links = naddrsIn(note.content).filter(
      (a) => a.kind === article.kind && a.author.toLowerCase() === pubkeyHex.toLowerCase(),
    );
    // Detached: the link must name the key the article will publish under. Attached: the key the
    // placeholder promises when it is blank (the title's) is the trap — the episode key is not.
    const titleKey = revisionKeyFrom(articleDraft.fields.title ?? "");
    const broken = articleD
      ? articleDraft.attach
        ? links.find((a) => a.d === titleKey && a.d !== articleD)
        : links.find((a) => a.d !== articleD)
      : undefined;
    if (broken) {
      // An attached article publishes under the episode's key whatever the Revision key holds, so
      // "fill the Revision key" would name a field that cannot fix it; the link or the switch can.
      const fix = articleDraft.attach
        ? `update the note's link to “${articleD}”, or untick attached to the show and set the Revision key`
        : "fill the Revision key so the two agree";
      warnings.push({
        where: "revisionKey",
        event: "article",
        message: `the note links an article address for “${broken.d}”, but this article publishes as “${articleD}” — ${fix}`,
      });
    }
    const articleImage = (articleDraft.fields.image ?? "").trim();
    const noteImage = (noteDraft.fields.image ?? "").trim();
    if (noteDraft.reference === true && articleImage && noteImage) {
      warnings.push({
        where: "image",
        event: "note",
        message:
          "the note links the article and both carry a picture — the article card shows the article's picture and the note's Picture adds a second copy; clear the note's Picture so the picture appears once, not twice",
      });
    }
  }

  const enabled = events.filter((e) => e.enabled);
  return {
    ok: errors.length === 0 && enabled.length > 0,
    warnings,
    errors:
      enabled.length === 0 && errors.length === 0
        ? [{ where: "bundle", message: "nothing is included — tick at least one event to publish" }]
        : errors,
    events,
    empty: enabled.length === 0,
  };
}

/** Field-level helper kept for callers that only need the episode facts checked. */
export function validateContext(lane: Lane, context: Draft): FieldError[] {
  return checkFields(lane.context, context);
}

/**
 * NIP-99 classified listing — one addressable event per item, marked up so a marketplace can
 * render it. This is the lane localbitcoiners.com's market reads (`data-kinds="30402,30403"`),
 * and Shopstr's README claims NIP-99 too.
 *
 * No location: the owner asked to leave it out for now.
 */
export const merchListing: Lane = {
  id: "merch-listing",
  title: "Shop item",
  conventionsVersion: 2,
  // Optional: a listing may be about an episode (selling the record you talked about). Blank
  // is fine — that is a plain shop item.
  context: [
    {
      key: "podcastGuid",
      label: "Podcast GUID",
      kind: "uuid",
      required: false,
      hint: "only if this item is about the show — attach it to attach the listing",
    },
    {
      key: "itemGuid",
      label: "Episode GUID",
      kind: "uuid",
      required: false,
      hint: "only if this item is about a specific episode",
    },
  ],
  events: [
    {
      id: "listing",
      kind: 30402,
      label: "Listing",
      description:
        "One item for sale. Addressable, so marking it sold is a revision under the same id, not a new listing.",
      defaultOn: true,
      order: 10,
      attachDefault: false,
      toggles: [{ id: "shopstr", label: "also list on Shopstr", defaultOn: false }],
      fields: [
        { key: "title", label: "Item name", kind: "text", required: true, maxLength: 120 },
        {
          key: "slug",
          label: "Listing id",
          kind: "text",
          required: true,
          maxLength: 60,
          hint: "short and stable — changing it makes a different listing",
        },
        {
          key: "body",
          label: "Description",
          kind: "longtext",
          required: true,
          hint: "markdown; this is what the buyer reads",
        },
        {
          key: "images",
          label: "Image URLs",
          kind: "lines",
          required: true,
          hint: "one per line — marketplaces drop listings without an image",
        },
        { key: "price", label: "Price", kind: "text", required: true, hint: "number only, e.g. 25" },
        { key: "currency", label: "Currency", kind: "text", required: true, hint: "USD, EUR, BTC…" },
        {
          key: "categories",
          label: "Categories",
          kind: "lines",
          required: false,
          hint: "one per line, e.g. music / apparel",
        },
        {
          key: "status",
          label: "Status",
          kind: "text",
          required: false,
          hint: "active or sold — blank means active",
        },
      ],
      tags: [
        {
          tag: "d",
          field: "slug",
          required: true,
          because: "the listing id is how a later edit replaces this one instead of duplicating it",
          plain: "listing id: {slug}",
        },
        { tag: "title", field: "title", required: true, plain: "named “{title}”" },
        {
          tag: "price",
          field: "price",
          required: true,
          extra: [{ field: "currency" }],
          plain: "priced {price} {currency}",
        },
        {
          tag: "image",
          field: "images",
          repeat: true,
          required: true,
          because: "marketplace cards silently skip a listing with no image",
          plain: "with images",
        },
        { tag: "t", field: "categories", repeat: true, required: false, plain: "categories: {categories}" },
        { tag: "status", field: "status", required: false, plain: "status {status}" },
        {
          tag: "t",
          const: "shopstr",
          required: false,
          when: "shopstr",
          plain: "listed under shopstr's category so its market finds it",
        },
        clientTag,
        // Attaching the listing to an episode is optional, and never required by NIP-99 —
        // it exists so an i-tag indexer can file the item under the episode it belongs to.
        {
          tag: "i",
          template: "podcast:guid:{podcastGuid}",
          externalType: "podcast:guid",
          required: true,
          episode: true,
          because: "you attached it to the show, so it needs the show's id",
          plain: "filed under your podcast {podcastGuid}",
        },
        {
          tag: "i",
          template: "podcast:item:guid:{itemGuid}",
          externalType: "podcast:item:guid",
          required: true,
          episode: true,
          because: "you attached it to an episode, so it needs that episode's id",
          plain: "filed under this episode {itemGuid}",
        },
      ],
    },
    {
      id: "announcement",
      kind: 1,
      label: "Announcement note",
      description:
        "The thing that actually shows up in an episode's comments. Says what it is and links to the listing.",
      defaultOn: false,
      order: 20,
      attachDefault: true,
      fields: [
        {
          key: "body",
          label: "Note",
          kind: "longtext",
          required: true,
          maxLength: 1000,
          hint: "e.g. the record from this episode is for sale",
        },
      ],
      reference: { target: "listing", label: "shows with the listing", defaultOn: true, tag: "a" },
      tags: [
        {
          tag: "i",
          template: "podcast:guid:{podcastGuid}",
          externalType: "podcast:guid",
          required: true,
          episode: true,
          because: "without it the note is not part of the episode's thread",
          plain: "attached to your podcast {podcastGuid}",
        },
        {
          tag: "i",
          template: "podcast:item:guid:{itemGuid}",
          externalType: "podcast:item:guid",
          required: true,
          episode: true,
          because: "this is the tag a client matches to the episode",
          plain: "attached to this episode {itemGuid}",
        },
        clientTag,
      ],
    },
  ],
};
