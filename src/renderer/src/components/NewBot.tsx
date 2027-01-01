import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@shared/i18n";
import { gateway, keptGateway, shownHostHttp, shownHostRpc } from "../gateway";
import { SummaryHost } from "../state/useStepSummaries";
import {
  BOTS_META_KEY,
  keptColor,
  rosterFromProfiles,
  type Bot,
} from "../state/bots";
import {
  MAIN_PROFILE,
  composeSoul,
  createParams,
  isValidSlug,
  modelPinned,
  needsModel,
  nextFreeFace,
  slugFrom,
  titleFor,
  type NewBotDraft,
} from "../state/botActions";
import {
  FACE_COUNT,
  faceHex,
  faceName,
  metaOutcome,
  normalizedPicture,
} from "../state/botEditor";
import { starterFace } from "../state/starterFaces";
import { avatarChanged } from "../state/useBots";
import { turnOnPluginForNewBot } from "../state/botPlugin";
import { StarterFaceArt } from "./StarterFaceArt";
import { Icon } from "./icons";
import { ModelChooser } from "./ModelChooser";
import { useModelCatalog } from "../state/modelCatalog";
import { REASONING_LEVELS } from "../state/models";
import { saveProfileReasoning } from "../state/profileReasoning";
import { ModelCatalogNote, RefreshModelsButton } from "./ModelCatalogNote";
import { mayMove, movingPicture, TooLargeError } from "../state/movingPicture";
import type { HostBadge } from "../state/keptHosts";
import { HostBadgeMark } from "./CombinedDashboards";
import { Select } from "./Select";

/** A dashboard New Bot can make the bot on, in a combined group: the one on screen and every other kept connected. */
export interface NewBotDashboard {
  url: string;
  name: string;
  badge: HostBadge | null;
  /** The profiles and bots it last listed, which a new name stays clear of. */
  taken: readonly string[];
}

interface Props {
  /** Every bot, hidden ones too: a new name and face stay clear of them. */
  bots: Bot[];
  /** Hermes adds the messaging section to a new bot's SOUL itself. */
  protocol: boolean;
  /** The shown dashboard's address: pins creates and follow-up writes across a switch (issue 1312). */
  host?: string;
  onClose: () => void;
  /**
   * The bot was made: `introduce` when it can reach a model and should say hello in its Bot Chat; `host` when it was
   * made on another combined dashboard, in place through its kept connection.
   */
  onCreated: (
    bot: Bot | null,
    introduce: boolean,
    warning: string | null,
    host?: string,
  ) => void;
  /** In a combined group: where the bot can be made, the one on screen first. */
  dashboards?: NewBotDashboard[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * New Bot, after the phone's and Hermes Desktop's: a profile copied from the
 * main one (its keys and accounts shared unless Advanced says otherwise),
 * with a composed SOUL, then its face, color and picture. It says hello in
 * its Bot Chat once its profile can reach a model.
 */
export function NewBot({
  bots,
  protocol,
  host: hostProp,
  onClose,
  onCreated,
  dashboards,
}: Props) {
  const contextHost = useContext(SummaryHost);
  const pageHost =
    hostProp ?? (contextHost || dashboards?.[0]?.url || undefined);
  /** This sheet's calls, pinned to the dashboard it was drawn for: refused by main once another is shown (issue 1312). */
  const rpc = useMemo(
    () => (pageHost ? shownHostRpc(pageHost) : gateway.rpc),
    [pageHost],
  );
  const http = useMemo(
    () => (pageHost ? shownHostHttp(pageHost) : gateway.http),
    [pageHost],
  );
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [soul, setSoul] = useState("");
  const [face, setFace] = useState(() => nextFreeFace(bots));
  const [picture, setPicture] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  /** The new bot's reasoning; '' keeps its Start From profile's. */
  const [reasoning, setReasoning] = useState("");
  const [cloneFrom, setCloneFrom] = useState(MAIN_PROFILE);
  const [shareAuth, setShareAuth] = useState(true);
  // The dashboard it's made on: the one on screen until another is picked.
  const [target, setTarget] = useState(dashboards?.[0]?.url ?? "");
  const elsewhere =
    !!dashboards?.length && target !== dashboards[0]!.url
      ? dashboards.find((d) => d.url === target)
      : undefined;
  const [noSkills, setNoSkills] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const movingPicker = useRef<HTMLInputElement>(null);
  const [making, setMaking] = useState(false);
  /** Choose GIF or Video: a picture that moves, or a video, becomes a looping one; a still is used as a photo. */
  const pickMoving = async (file: File) => {
    setMaking(true);
    try {
      setPicture(
        (mayMove(file) ? await movingPicture(file) : null) ??
          (await normalizedPicture(file)),
      );
      setError(null);
    } catch (e) {
      setError(
        e instanceof TooLargeError
          ? t("That animation is too large. Try a shorter or simpler clip.")
          : t("That picture could not be used."),
      );
    } finally {
      setMaking(false);
    }
  };

  const catalog = useModelCatalog(
    useMemo(
      () =>
        cloneFrom && cloneFrom !== MAIN_PROFILE
          ? { explicit_only: true, profile: cloneFrom }
          : { explicit_only: true },
      [cloneFrom],
    ),
  );
  const providers = catalog.providers ?? [];

  const slug = slugFrom(name);
  const taken = elsewhere
    ? elsewhere.taken.some((n) => n.toLowerCase() === slug)
    : bots.some((b) => b.name.toLowerCase() === slug);
  const nameNote = !name.trim()
    ? null
    : !isValidSlug(slug)
      ? t("Use at least one letter or number.")
      : taken
        ? t("A profile named {name} already exists.", { name: slug })
        : t("Profile ID: {name}", { name: slug });
  const canCreate = !!name.trim() && isValidSlug(slug) && !taken && !saving;
  const startFrom = [
    MAIN_PROFILE,
    ...bots
      .filter((b) => !b.isDefault && b.name !== MAIN_PROFILE)
      .map((b) => b.name),
  ];
  const startTitle = (n: string) =>
    n === MAIN_PROFILE
      ? t("Main Profile")
      : (bots.find((b) => b.name === n)?.title ?? n);

  const create = async () => {
    if (!canCreate) return;
    const signal = leaving.current?.signal;
    setSaving(true);
    setError(null);
    // Another dashboard picked: made there in place, through its kept connection, with no switch (the phone's
    // BotEditorSheet). What this sheet read (models, profiles to start from) is this dashboard's, so there it starts
    // from its main profile with its own defaults, and its SOUL names that dashboard's bots.
    const far = elsewhere ? keptGateway(elsewhere.url) : null;
    const on = far ?? { rpc, http };
    const title = titleFor(name);
    const mission = description.trim();
    const [provider = "", model = ""] = pick.split("\n");
    const draft: NewBotDraft = far
      ? {
          name,
          description: mission,
          soul,
          provider: "",
          model: "",
          cloneFrom: MAIN_PROFILE,
          shareAuth,
          noSkills: false,
        }
      : {
          name,
          description: mission,
          soul,
          provider: pick ? provider : "",
          model: pick ? model : "",
          cloneFrom,
          shareAuth,
          noSkills,
        };
    let created: unknown;
    let pinWarning: string | null = null;
    try {
      const there = far
        ? rosterFromProfiles(await far.rpc("profiles.list", {}))
        : null;
      if (signal?.aborted) return;
      const params = createParams(
        slug,
        mission,
        composeSoul({
          name: slug,
          title,
          description: mission,
          customSoul: soul,
          serverInjectsProtocol: there ? there.protocol : protocol,
          roster: there ? [...there.bots, ...there.hidden] : bots,
        }),
        draft,
      );
      created = await on.rpc("profiles.create", params);
      if (!modelPinned(params, created))
        pinWarning = t("The model was not saved.");
    } catch (e) {
      if (!signal?.aborted) {
        setError(t("Could not create the agent: {error}", { error: message(e) }));
        setSaving(false);
      }
      return;
    }
    if (signal?.aborted) return;
    const warnings: string[] = [];
    // The picture goes first, so the look only claims a photo the store holds.
    let photoSaved = false;
    if (picture) {
      try {
        await on.rpc("profiles.set_asset", {
          name: slug,
          asset: "avatar",
          data: picture,
        });
        photoSaved = true;
        avatarChanged(slug);
      } catch {
        photoSaved = false;
      }
      if (signal?.aborted) return;
    }
    const meta: Record<string, unknown> = {
      created: Date.now(),
      face,
      color: faceHex(starterFace(face)),
    };
    if (title) meta.title = title;
    if (photoSaved) Object.assign(meta, { imageKind: "photo", custom: true });
    let lookSaved = true;
    try {
      lookSaved =
        metaOutcome(
          await on.rpc("profiles.configure", {
            name: slug,
            ui_meta: { [BOTS_META_KEY]: meta },
          }),
        ) !== "failed";
    } catch {
      lookSaved = false;
    }
    if (signal?.aborted) return;
    if (!lookSaved || (picture && !photoSaved))
      warnings.push(
        t(
          "The agent was created, but its picture or look was not saved. Edit the agent to try again.",
        ),
      );
    if (pinWarning) warnings.push(pinWarning);
    // In its config, as Edit Bot saves it: `profiles.create` takes no level.
    if (reasoning && !far) {
      await saveProfileReasoning(http, slug, reasoning).catch(() =>
        warnings.push(t("The reasoning was not saved.")),
      );
      if (signal?.aborted) return;
    }
    // The bot can use Conduit's features from the start: its profile gets the plugin turned on (issue 2803).
    const pluginWarning = await turnOnPluginForNewBot(
      on.http,
      slug,
      !draft.cloneFrom.trim(),
    );
    if (signal?.aborted) return;
    if (pluginWarning) warnings.push(pluginWarning);
    // The hello is a real model turn: a bot that can't reach a model skips it and says so.
    const missing = needsModel(
      await on.rpc("setup.runtime_check", { profile: slug }).catch(() => null),
    );
    if (signal?.aborted) return;
    if (missing)
      warnings.push(
        t(
          "No model is ready for this agent yet, so it skipped its introduction. Edit the agent and pick a model.",
        ),
      );
    const fresh = await on
      .rpc("profiles.list", { include_sessions: true })
      .then((body) => {
        const roster = rosterFromProfiles(body);
        return (
          [...roster.bots, ...roster.hidden].find((b) => b.name === slug) ??
          null
        );
      })
      .catch(() => null);
    if (signal?.aborted) return;
    setSaving(false);
    onCreated(
      fresh,
      !missing,
      warnings.length ? warnings.join(" ") : null,
      elsewhere?.url,
    );
  };

  const color = keptColor(faceHex(starterFace(face)));

  return (
    <main aria-label={t('New Agent')} className="settings bot-editor">
      <div className="pset">
        <div className="pulse-head">
          <button
            className="staged-remove"
            aria-label={t("Back")}
            title={t("Back")}
            onClick={onClose}
          >
            <Icon name="back" />
          </button>
          <h1>{t("New Agent")}</h1>
          <span className="spacer" />
          <button className="secondary" onClick={onClose} disabled={saving}>
            {t("Cancel")}
          </button>
          <button
            className="primary"
            onClick={() => void create()}
            disabled={!canCreate}
          >
            {saving ? t("Creating…") : t("Create")}
          </button>
        </div>
        <p className="meta">
          {t("The agent gets its own Hermes profile, chat, memory and skills.")}
        </p>
        {error ? <p className="error-text">{error}</p> : null}

        <section className="pset-section">
          <h2>{t("Name")}</h2>
          <input
            className="pset-note"
            value={name}
            autoFocus
            placeholder={t("Name")}
            onChange={(e) => setName(e.target.value)}
            aria-label={t("Name")}
          />
          {nameNote ? (
            <p className={taken || !isValidSlug(slug) ? "error-text" : "meta"}>
              {nameNote}
            </p>
          ) : null}
        </section>

        {dashboards?.length ? (
          <section className="pset-section">
            <h2>{t("Dashboard")}</h2>
            <div
              className="pulse-hosts"
              role="radiogroup"
              aria-label={t("Dashboard")}
            >
              {dashboards.map((d) => (
                <button
                  key={d.url}
                  role="radio"
                  aria-checked={target === d.url}
                  className={target === d.url ? "on" : undefined}
                  onClick={() => setTarget(d.url)}
                  disabled={saving}
                >
                  {d.badge ? <HostBadgeMark badge={d.badge} /> : null}
                  {d.name}
                </button>
              ))}
            </div>
            {elsewhere ? (
              <p className="meta">
                {t(
                  "Create makes the agent on {host}, from its main profile with its default model, skills and tools.",
                  { host: elsewhere.name },
                )}
              </p>
            ) : null}
          </section>
        ) : null}

        <section className="pset-section">
          <h2>{t("Picture")}</h2>
          <div className="bot-editor-picture">
            <span
              className="bot-avatar"
              style={{ width: 96, height: 96 }}
              aria-hidden="true"
            >
              {picture ? (
                <img src={picture} alt="" draggable={false} />
              ) : (
                <StarterFaceArt face={starterFace(face)} background={color} />
              )}
            </span>
            <div className="pset-actions">
              <button
                className="secondary"
                onClick={() => picker.current?.click()}
                disabled={saving || making}
              >
                {t("Choose Photo")}
              </button>
              <button
                className="secondary"
                onClick={() => movingPicker.current?.click()}
                disabled={saving || making}
              >
                {making ? t("Working…") : t("Choose GIF or Video")}
              </button>
              {picture ? (
                <button
                  className="secondary"
                  onClick={() => setPicture(null)}
                  disabled={saving}
                >
                  {t("Remove Photo")}
                </button>
              ) : null}
            </div>
            <input
              ref={picker}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file)
                  normalizedPicture(file)
                    .then(setPicture)
                    .catch(() =>
                      setError(t("That picture could not be used.")),
                    );
              }}
            />
            <input
              ref={movingPicker}
              type="file"
              accept="image/gif,image/webp,image/png,video/mp4,video/quicktime,video/webm"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void pickMoving(file);
              }}
            />
          </div>
          <p className="meta">
            {t(
              "A GIF, a short video or a picture brought to life moves on Agents Home and in Hermes Desktop.",
            )}
          </p>
          <div className="bot-faces" role="radiogroup" aria-label={t("Face")}>
            {Array.from({ length: FACE_COUNT }, (_, index) => (
              <button
                key={index}
                role="radio"
                aria-checked={face === index}
                aria-label={faceName(index)}
                title={faceName(index)}
                className={`bot-face${face === index ? " on" : ""}`}
                onClick={() => setFace(index)}
              >
                <StarterFaceArt face={starterFace(index)} />
              </button>
            ))}
          </div>
          <p className="meta">
            {t(
              "Shown until the agent has a picture. Its color is the agent's color in CollaborativeIA.",
            )}
          </p>
        </section>

        <section className="pset-section">
          <h2>{t("Description")}</h2>
          <textarea
            className="pset-note"
            rows={2}
            value={description}
            placeholder={t("What this agent is for")}
            onChange={(e) => setDescription(e.target.value)}
            aria-label={t("Description")}
          />
        </section>

        <section className="pset-section">
          <h2>{t("Personality")}</h2>
          <textarea
            className="pset-note bot-soul"
            rows={6}
            value={soul}
            placeholder={t(
              "Optional. Leave empty to start from a short identity built from the name and description.",
            )}
            onChange={(e) => setSoul(e.target.value)}
            aria-label={t("Personality")}
          />
          <p className="meta">{t("Saved as the agent's SOUL.md.")}</p>
        </section>

        {/* Another dashboard's agent starts from its main profile with its own defaults (the caption above): this one's models and profiles don't apply there. */}
        {elsewhere ? null : (
          <section className="pset-section">
            <h2 className="model-section-title">
              {t("Model")}
              <RefreshModelsButton catalog={catalog} />
            </h2>
            <ModelChooser
              value={pick}
              onChange={setPick}
              providers={providers}
              defaultLabel={t("Default")}
              label={t("Model")}
              disabled={!catalog.answered}
              reasoning={{
                value: reasoning,
                levels: REASONING_LEVELS,
                inheritLabel: t("Same as Start From"),
                onChange: setReasoning,
              }}
            />
            <ModelCatalogNote catalog={catalog} />
          </section>
        )}

        <section className="pset-section">
          <h2>{t("Advanced")}</h2>
          {elsewhere ? null : (
            <div className="pset-row">
              <span>{t("Start From")}</span>
              <Select
                className="language-select"
                value={cloneFrom}
                aria-label={t("Start From")}
                onChange={(picked) => setCloneFrom(picked)}
              >
                {startFrom.map((n) => (
                  <option key={n} value={n}>
                    {startTitle(n)}
                  </option>
                ))}
                <option value="">{t("Fresh Profile")}</option>
              </Select>
            </div>
          )}
          <label className="toggle">
            <input
              type="checkbox"
              role="switch"
              checked={shareAuth}
              onChange={(e) => setShareAuth(e.target.checked)}
            />
            {t("Share Keys and Accounts")}
          </label>
          {elsewhere ? null : (
            <label className="toggle">
              <input
                type="checkbox"
                role="switch"
                checked={noSkills}
                onChange={(e) => setNoSkills(e.target.checked)}
              />
              {t("Skip Bundled Skills")}
            </label>
          )}
          <p className="meta">
            {cloneFrom || elsewhere
              ? t(
                  "Shared keys and accounts stay one set with the main profile, so a sign-in refresh in one never signs the other out. Turn it off for a separate copy.",
                )
              : noSkills
                ? t(
                    "A fresh profile starts with Hermes' default tools. Edit the agent afterwards to change them.",
                  )
                : t(
                    "A fresh profile starts with Hermes' bundled skills and default tools. Edit the agent afterwards to change them.",
                  )}
          </p>
        </section>
      </div>
    </main>
  );
}
