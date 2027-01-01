import { WorkRing } from "./WorkRing";
import { FitText } from "./FitText";
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type MouseEvent, type ReactNode, type SetStateAction } from "react";
import type { BotWork } from "../state/useWork";
import { capacityText } from "../state/work";
import { timeLabel } from "../state/chats";
import { keptColor, type Bot } from "../state/bots";
import { GlowContext } from "./GlowColors";
import {
  addToDraft,
  defaultRoomName,
  ROOM_MAX_MEMBERS,
  ROOM_MIN_MEMBERS,
  type Room,
} from "../state/groups";
import { starterFace } from "../state/starterFaces";
import { useAvatar, useFace, useFacePlays } from "../state/useBots";
import { canDelete } from "../state/botActions";
import { matchesBot, sectionOpen } from "../state/botSearch";
import { HideListButton } from "./HideListButton";
import { Icon } from "./icons";
import { Orb } from "./Orb";
import { orbForDoing } from "../state/liveDoing";
import { FacePet } from "./FacePet";
import { MovingFace } from "./MovingFace";
import { PetSprite } from "./PetSprite";
import { usePet, usePetPicture } from "../state/pets";
import { inviteRowLine, type RoomInvite } from "../state/roomInvites";
import { copyLine, copyRoom, isOver, type RoomCopy } from "../state/roomCopies";
import { draftLine, type RoomDraft } from "../state/roomDrafts";
import { lookPictureUrl, memberLook, type RoomLook, type RoomLooks } from "../state/roomLooks";
import { StarterFaceArt } from "./StarterFaceArt";
import { t } from "@shared/i18n";
import { keptHiddenBots, type HostBadge, type OtherBot, type OtherRoom } from "../state/keptHosts";
import { keptWorkKey } from "../state/keptHosts";
import { canAddFar, mixedBotKey, mixedTiles, neighbour, pinnedBand, stepLine, type MixedTile } from "../state/botOrder";
import type { OwnHermesBot } from "../state/roomDrafts";
import { HostBadgeMark } from "./CombinedDashboards";
import { botSideScroll } from "../state/keptScroll";
import { useListMotion } from "../state/listMotion";
import { MeasuringStrategy, closestCenter, pointerWithin, useDroppable, type CollisionDetection, type DragEndEvent, type DragOverEvent, type Modifier, type UniqueIdentifier } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { DragArea, SortableBlock, SortableButton, nearestPlace, onlyVertical } from "./Sortable";
import { BotSideWork } from "./BotSideWork";
import { ExampleRows } from "./ExampleWork";
import { openExample } from "../state/exampleWork";
import { SIDE_MOST, isItsWork, namedWork, sideWork, type SideWork, type WorkChat } from "../state/workSide";
import { AvatarShapeTip, BotsGesturesTip } from "./Tips";
import { retireTip } from "../state/tips";
import { categoryNamesOf, categorySections, movingCategory, renamingCategory, refileTiles, sameCategory, cleanName, useFoldedCategories, type CategorySection } from "../state/botCategories";
import { ask, askText } from "../state/dialogs";
import { ManageCategoriesSheet } from "./ManageCategoriesSheet";


/** What a bot's right-click menu can do, besides Edit Bot. */
export type BotAction = "pin" | "unpin" | "duplicate" | "hide" | "show" | "delete";

/**
 * The face a reply's header draws for `bot`, moving on the newest reply. It
 * keeps one identity while the bot looks the same, so the transcript's
 * memoized replies aren't redrawn each time the roster is read again.
 */
export function useReplyFace(bot: Bot | undefined): ((moving: boolean) => ReactNode) | undefined {
  // Only what the face draws, so a new last line doesn't redraw every reply.
  const look = bot ? [bot.name, bot.title, bot.hasAvatar, bot.face, bot.color ?? ""].join("\t") : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (bot ? (moving: boolean) => <BotAvatar bot={bot} size={22} moving={moving} /> : undefined), [look]);
}

/**
 * A bot's face. A moving picture plays only where the face is what you're
 * looking at (`moving`: the bots sidebar, the newest reply's face, the editor),
 * and never with Reduce Motion; everywhere else it keeps its first frame.
 */
export function BotAvatar({ bot, size, moving = false, host }: { bot: Bot; size: number; moving?: boolean; host?: string }) {
  const picture = useAvatar(bot.name, bot.hasAvatar, host);
  const url = useFace(picture, moving);
  const plays = useFacePlays(picture, moving);
  // Its ring is its chat's glow color, as on the phone.
  const color = useContext(GlowContext)(bot.name);
  // Pets as pictures (Appearance › Pets): the bot's pet in its face, idling where the face moves, another combined
  // dashboard's bot's read from its own dashboard (`host`).
  const pet = usePet(bot.name, host, usePetPicture());
  if (pet) {
    return (
      <span
        className="bot-avatar pet-picture"
        style={{
          width: size,
          height: size,
          ["--face-ring" as string]: `color-mix(in srgb, ${color} 25%, transparent)`,
          background: `color-mix(in srgb, ${color} 16%, var(--composer))`,
        }}
        aria-hidden="true"
      >
        <PetSprite info={pet} state="idle" height={Math.round(size * 0.92)} still={!moving} />
      </span>
    );
  }
  return (
    <span
      className="bot-avatar"
      style={{
        width: size,
        height: size,
        // Drawn inside its edge by .bot-avatar::after, so no clipping parent cuts it.
        ["--face-ring" as string]: `color-mix(in srgb, ${color} 25%, transparent)`,
      }}
      aria-hidden="true"
    >
      {url && plays ? (
        <MovingFace url={url} size={size} />
      ) : url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        <StarterFaceArt
          face={starterFace(bot.face)}
          background={keptColor(bot.color)}
        />
      )}
    </span>
  );
}

/**
 * Another person, or another person's agent, as their own Conduit draws them (a room look), else their initial.
 * `person` is for a human's own picture, which stays round; an agent's face is a squircle like any bot's.
 */
export function LookFace({ look, name, size, person }: { look?: RoomLook; name: string; size: number; person?: boolean }) {
  const url = lookPictureUrl(look);
  return (
    <span
      className={person ? "bot-avatar look-face person" : "bot-avatar look-face"}
      style={{
        width: size,
        height: size,
        background: url ? undefined : look?.color,
        color: url || !look?.color ? undefined : "#fff",
        ["--face-ring" as string]: look?.color ? `color-mix(in srgb, ${look.color} 25%, transparent)` : undefined,
      }}
      aria-hidden="true"
    >
      {url ? (
        <img src={url} alt="" draggable={false} />
      ) : (
        <span className="look-initial" style={{ fontSize: Math.max(8, size * 0.45) }}>
          {name.trim().charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );
}

/** A room's icon: its bots' faces overlapping, with other people's agents that have a look. */
export function RoomFaces({
  room,
  bots,
  size,
  looks,
  host,
}: {
  room: Pick<Room, "members">;
  bots: Bot[];
  size: number;
  looks?: RoomLooks;
  /** Another combined host the bots are on, whose pictures they show. */
  host?: string;
}) {
  const shown = room.members
    .flatMap((m): ({ key: string; bot: Bot } | { key: string; look: RoomLook; name: string })[] => {
      if (m.peer) {
        const look = memberLook(looks, m);
        return look ? [{ key: `peer:${m.memberId}`, look, name: m.displayName ?? m.memberId }] : [];
      }
      const bot = bots.find((b) => b.name === (m.profile ?? m.memberId));
      return bot ? [{ key: bot.name, bot }] : [];
    })
    .slice(0, 4);
  return (
    <span className="room-faces" style={{ height: size }} aria-hidden="true">
      {shown.map((face, i) => (
        <span
          key={face.key}
          style={{ marginLeft: i ? -size * 0.38 : 0, zIndex: shown.length - i }}
        >
          {"bot" in face ? <BotAvatar bot={face.bot} size={size} host={host} /> : <LookFace look={face.look} name={face.name} size={size} />}
        </span>
      ))}
    </span>
  );
}

interface Props {
  bots: Bot[] | null;
  error: string | null;
  runningProfiles: ReadonlySet<string>;
  /** What the open chat's reply is doing now ("Running a command"), and its bot, while it answers. */
  liveDoing?: { bot: string; text: string } | null;
  /** What each bot answering in any chat is doing there, as the plugin notes it (null when it doesn't). */
  otherChatsDoing?: ReadonlyMap<string, string | null>;
  rooms: Room[] | null;
  canStartRooms: boolean;
  onOpen: (bot: Bot) => void;
  /**
   * Open in New Window, in a bot's menu: its Bot Chat in a window of its own, or its window to the front when it has
   * one (`shown`). `host`: another combined dashboard's bot. A bot with no Bot Chat yet has no such line.
   */
  openInWindow?: { shown: (bot: Bot) => boolean; open: (bot: Bot, host?: string) => void };
  onOpenRoom: (room: Room) => void;
  onCreateRoom: (roomId: string, name: string, bots: Bot[]) => Promise<Room>;
  /** Edit Bot, from a bot's right-click menu; `host`: another combined dashboard's bot, whose editor opens there. */
  onEdit?: (bot: Bot, host?: string) => void;
  /** Share with a guest, on the hosts whose plugin keeps guests (notifier#1751): the one on screen or another combined one. */
  shareWithGuest?: {
    hosts: ReadonlySet<string>;
    open: (bot: Bot, host: string) => void;
  };
  /** Each bot's workstreams: what needs you and what's working. */
  work?: ReadonlyMap<string, BotWork>;
  /** Bots hidden from the list, shown under Hidden with Show. */
  hidden?: Bot[];
  onNewBot?: () => void;
  /** Pin, Duplicate, Hide, Show or Delete, each on the bot's own host (`host`: another combined dashboard's); answers what went wrong, if anything. */
  onAction?: (kind: BotAction, bot: Bot, host?: string) => Promise<string | null>;
  notice?: string | null;
  onDismissNotice?: () => void;
  /** Invites to rooms people you've linked host, as Group chats lists them. */
  invites?: RoomInvite[];
  onOpenInvite?: (invite: RoomInvite) => void;
  /** Rooms people you've linked host that your agents are in, from this Hermes' copies: each in its invite's place. */
  copies?: RoomCopy[];
  onOpenCopy?: (copy: RoomCopy) => void;
  /** The copies an agent of yours waits in for your approval. */
  copiesWaiting?: ReadonlySet<string>;
  /** Rooms with people you've linked that haven't started: who they wait for, or why they ended. */
  drafts?: RoomDraft[];
  onOpenDraft?: (draft: RoomDraft) => void;
  /** New Group Chat: your bots, and people you've linked. */
  onNewGroup?: () => void;
  /** How the rooms over Links look, by room id: other people's agents' faces. */
  roomLooks?: Record<string, RoomLooks>;
  /** Combined dashboards: the other hosts' bots mixed in with this host's, badged, each opening through a switch. */
  otherBots?: OtherBot[];
  /** Saved Dashboards' order, by address: the mixed grid's until it's arranged. */
  savedHosts?: string[];
  /** The combined dashboards kept live beside this one: a category rename or delete re-files their hidden bots too. */
  keptHostUrls?: string[];
  /** The mixed grid's order (botOrder.ts mixedBotKey), kept on this computer. */
  mixedOrder?: string[];
  /** A mixed grid's portrait dropped on another's place (null: at the end), by their keys. */
  onMoveMixed?: (dragged: string, target: string | null, shown: string[]) => void;
  /** This host's portrait dropped on another's place (null: at the end), by bot name, among `shown`. */
  onMoveBot?: (moved: string, target: string | null, shown: string[]) => void;
  /** Another dashboard's bot as your own other Hermes brings it into a room here, or null when none does. */
  farFor?: (host: string, name: string) => OwnHermesBot | null;
  /** Starts a room with this host's bots and your other Hermes' (a draft they join by themselves). */
  onCreateFarDraft?: (name: string, bots: Bot[], far: OwnHermesBot[]) => Promise<"made" | "sending">;
  /** A group chat's tile dropped on another's place (null: at the end), by room id, among `shown`. */
  onMoveRoom?: (moved: string, target: string | null, shown: string[]) => void;
  /** Group Settings from a group chat's right-click menu: opens the room, then its settings. Left out where the host can't edit them. */
  onRoomSettings?: (room: Room) => void;
  /**
   * Delete Group Chat (the host's `groups.disband`) from a group chat's menu, left out where the host doesn't have `groups.disband`: the warning the
   * confirmation shows, and the call that ends the room and reads the list again (it throws on a refusal).
   */
  roomDisband?: { warning: (room: Room) => Promise<string>; run: (room: Room) => Promise<void> };
  badgeFor?: (url: string) => HostBadge | null;
  onOpenOther?: (other: OtherBot) => void;
  /**
   * Combined dashboards: the other hosts' group chats, badged, each room once under the host you talk in it from,
   * opening through a switch; the ones Saved Dashboards puts before this host and after it, as each host shows
   * them, so a tap on one, which switches there, moves nothing.
   */
  otherRoomsBefore?: OtherRoom[];
  otherRoomsAfter?: OtherRoom[];
  /**
   * Delete Group Chat from another combined dashboard's room row, through its kept connection with no switch (#3280's
   * audit), offered where that host serves `groups.disband` (`hosts`): its warning and the call, as `roomDisband`'s.
   */
  otherRoomDisband?: { hosts: ReadonlySet<string>; warning: (host: string, room: Room) => Promise<string>; run: (host: string, room: Room) => Promise<void> };
  /** The other hosts' bots' work, by keptWorkKey, for their pills. */
  otherWork?: ReadonlyMap<string, BotWork>;
  onOpenOtherRoom?: (other: OtherRoom) => void;
  /** The host on screen: in a combined group its bots carry its badge too, so the group reads as one set. */
  hostUrl?: string;
  /**
   * Drawn as the sidebar beside the open chat or group chat instead of a
   * page (Eric, 2026-11-20): the bots as rows, Group chats under them, and
   * New Bot and New Group Chat on their headings. Names what's open.
   */
  /**
   * `openHost`: the open Bot Chat is another combined dashboard's, docked in place, so its bot is the one marked open.
   * `openIds`: the open chat, by every id it goes by, for the workstream row that is it; `openWork`: the open
   * workstream, listed even once it's resolved or old.
   */
  side: { openProfile?: string; openRoomId?: string; openHost?: string; openIds?: readonly (string | null | undefined)[]; openWork?: WorkChat | null };
  /** A bot's workstream, picked from the rows under it; without it, none are listed. */
  onOpenWork?: (tile: MixedTile, chat: WorkChat) => void;
  /** A bot's Work list, from the last of those rows. */
  onAllWork?: (tile: MixedTile) => void;
  /** Hides the list beside the chat: the « at its top. */
  onHide?: () => void;
  /**
   * The group chat being started, kept by the window so it outlives this list (leaving Bots for
   * Chats and coming back keeps its picked bots and name, desktop#336). Without it, the list keeps its own.
   */
  draft?: BotsDraft | null;
  onDraft?: Dispatch<SetStateAction<BotsDraft | null>>;
  /**
   * Bot categories (state/botCategories.ts): the headings' order (synced as `bots.categories`), and a write
   * that files bots, this host's or another dashboard's on its own Hermes, under a name (null: none). Without
   * it, no headings and no Category in a bot's menu.
   */
  categories?: BotCategories;
  /** Settings > Appearance, from the avatar shape's tip. */
  onOpenAppearance?: () => void;
  /** Whether a bot's Bot Chat has a reply not seen here, for the gold dot on its face (state/botsUnread, hermes-conduit issue 4349). */
  botUnread?: (tile: MixedTile) => boolean;
  /** Whether a group chat has messages since it was last on screen; `host`: another combined dashboard's room. */
  roomUnread?: (room: Room, host?: string) => boolean;
}

export interface BotCategories {
  order: string[];
  setOrder: (next: string[]) => void;
  /** Files each tile's bot under `name` (null: out of its category); what to tell the person, or null. */
  file: (tiles: MixedTile[], name: string | null) => Promise<string | null>;
  /** This host's group chats filed under a category, room id to name (synced as `groups.categories`). */
  rooms?: Record<string, string>;
  /** Files a group chat under `name` (null: back to Group chats). */
  fileRoom?: (roomId: string, name: string | null) => void;
  /** Every group chat in `old` re-filed under `to` (null: back to Group chats). */
  refileRooms?: (old: string, to: string | null) => void;
}

/** A bot's pill: what needs you first, then what's working, then what waits on its own jobs, else nothing. */
export function workPill(work: BotWork | undefined): { text: string; needs: boolean; waits?: boolean } | null {
  if (!work) return null;
  if (work.needsYou > 0) return { text: t("{count} needs you", { count: work.needsYou }), needs: true };
  if (work.working > 0) return { text: t("{count} working", { count: work.working }), needs: false };
  const waiting = work.waiting ?? 0;
  if (waiting > 0) return { text: t("{count} waiting", { count: waiting }), needs: false, waits: true };
  return null;
}

/** Another combined dashboard's bot in a room being started, brought by your own other Hermes. */
interface FarMember {
  key: string;
  host: string;
  bot: Bot;
  far: OwnHermesBot;
}

/** A group chat being started from the bots: who's picked, its name, and whether it's being made. */
export interface BotsDraft {
  roomId: string;
  members: string[];
  /** Another dashboard's bots, brought over your own Link to it (a room's draft, not a room). */
  far?: FarMember[];
  name: string;
  busy: boolean;
  error?: string;
}

/**
 * The bots sidebar beside a Bot Chat or a group chat, Bots home's place on
 * the phone: the bots as rows with their work pill, Group chats under them,
 * Hidden at the end. A bot opens its Bot Chat. A bot dropped on another
 * starts a group chat: a bar lists the bots, more join by a drop or a click,
 * and Create makes the room.
 */
export function BotsHome({
  bots,
  error,
  runningProfiles,
  liveDoing,
  otherChatsDoing,
  rooms,
  canStartRooms,
  onOpen,
  openInWindow,
  onOpenRoom,
  onCreateRoom,
  onEdit,
  shareWithGuest,
  work,
  hidden,
  onNewBot,
  onAction,
  notice,
  onDismissNotice,
  invites,
  onOpenInvite,
  copies,
  onOpenCopy,
  copiesWaiting,
  drafts,
  onOpenDraft,
  onNewGroup,
  roomLooks,
  otherBots = [],
  otherRoomsBefore = [],
  otherRoomsAfter = [],
  otherRoomDisband,
  otherWork,
  onOpenOtherRoom,
  badgeFor,
  onOpenOther,
  onOpenWork,
  onAllWork,
  hostUrl,
  savedHosts = [],
  keptHostUrls = [],
  mixedOrder = [],
  onMoveMixed,
  onMoveBot,
  onMoveRoom,
  onRoomSettings,
  roomDisband,
  farFor,
  onCreateFarDraft,
  side,
  onHide,
  draft: keptDraft,
  onDraft,
  categories,
  onOpenAppearance,
  botUnread,
  roomUnread,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const act = (kind: BotAction, bot: Bot, host?: string) => {
    if (!onAction) return;
    setMenu(null);
    setBusy(true);
    setActionError(null);
    void onAction(kind, bot, host)
      .then(setActionError)
      .finally(() => setBusy(false));
  };
  const [menu, setMenu] = useState<{ bot: Bot; tile?: MixedTile; x: number; y: number } | null>(
    null,
  );
  /** A heading's menu: Rename…, Move Earlier and Later, Delete Category. */
  const [headingMenu, setHeadingMenu] = useState<{ name: string; x: number; y: number; fromRight?: boolean } | null>(null);
  const [managingCategories, setManagingCategories] = useState(false);
  /** A group chat's menu: Group Settings, Category (`sub`: its items showing), Move Earlier and Later, Delete Group Chat. */
  const [roomMenu, setRoomMenu] = useState<{ roomId: string; x: number; y: number; sub?: boolean } | null>(null);
  /** Another combined dashboard's group chat's menu: Delete Group Chat. */
  const [farRoomMenu, setFarRoomMenu] = useState<{ host: string; roomId: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!menu && !headingMenu && !roomMenu && !farRoomMenu) return;
    const close = () => {
      setMenu(null);
      setHeadingMenu(null);
      setRoomMenu(null);
      setFarRoomMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [menu, headingMenu, roomMenu, farRoomMenu]);
  const openMenu = onEdit
    ? (bot: Bot, tile?: MixedTile) => (e: MouseEvent) => {
        e.preventDefault();
        setHeadingMenu(null);
        setFarRoomMenu(null);
        setMenu({ bot, tile, x: e.clientX, y: e.clientY });
      }
    : undefined;
  // One grid: this host's bots in their order, or in a combined group every
  // dashboard's mixed in the group's order.
  const mixed = otherBots.length > 0 && !!hostUrl;
  const tiles: MixedTile[] = mixed
    ? mixedTiles(hostUrl!, bots ?? [], otherBots, savedHosts, mixedOrder)
    : (bots ?? []).map((bot) => ({ key: bot.name, host: hostUrl ?? "", bot, own: true }));
  const [botQuery, setBotQuery] = useState("");
  const searching = !!botQuery.trim();
  const workOf = (tile: MixedTile) => (tile.own ? work?.get(tile.bot.name) : otherWork?.get(keptWorkKey(tile.host, tile.bot.name)));
  /** A search finds a bot by its name, or by one of its workstreams': each bot's found ones. */
  const found = new Map(searching && onOpenWork ? tiles.map((tile) => [tile.key, namedWork(workOf(tile)?.chats ?? [], botQuery)] as const) : []);
  const foundWork = (tile: MixedTile) => found.get(tile.key) ?? [];
  const foundTile = (tile: MixedTile) => matchesBot(tile.bot.name, tile.bot.title, botQuery) || foundWork(tile).length > 0;
  const foundTiles = tiles.filter(foundTile);
  const foundHidden = (hidden ?? []).filter((bot) => matchesBot(bot.name, bot.title, botQuery));
  // Pinned bots as a band of larger tiles over the rest, as the phone's Bots Home draws them (hermes-conduit#3728,
  // desktop#1088); none while searching, as the phone's search shows one grid. The rest keep their rows and headings.
  const band = searching ? null : pinnedBand(tiles);
  const pinnedKeys = new Set(band?.pinned.map((tile) => tile.key) ?? []);
  const listTiles = band ? band.rest : foundTiles;
  // Dragging a filtered subset would rewrite the whole order with only its rows, so keep it still while searching.
  const shownKeys = (searching ? foundTiles : tiles).map((tile) => tile.key);
  const canMove = !searching && tiles.length > 1 && !!(mixed ? onMoveMixed : onMoveBot);
  const move = (dragged: string, target: string | null) => {
    if (mixed) onMoveMixed?.(dragged, target, shownKeys);
    else onMoveBot?.(dragged, target, shownKeys);
  };
  /** Move Earlier or Move Later from a bot's menu, or null at that end. Takes the tile: another dashboard's bot moves in the group's one order like this dashboard's. */
  const step = (tile: MixedTile, by: -1 | 1): (() => void) | null => {
    if (!canMove) return null;
    const key = mixed ? tile.key : tile.bot.name;
    // A bot steps only within the grid that draws it: the pinned band, its category heading, or the rest, as
    // dragging keeps it; a step across would reorder nothing on screen, since the band re-splits by pin and the
    // headings by category (hermes-conduit#3743).
    const part = band ? (pinnedKeys.has(key) ? band.pinned : band.rest).map((tile) => tile.key) : shownKeys;
    const among = stepLine(key, (sections ?? []).map((section) => section.items.map((tile) => tile.key)), part);
    const next = neighbour(among, key, by);
    return next
      ? () => {
          // The person has found how to arrange the bots: the gestures' tip goes.
          retireTip("botsGestures");
          move(key, next);
        }
      : null;
  };
  const ownBadge = hostUrl && badgeFor ? badgeFor(hostUrl) : null;
  const [ownDraft, setOwnDraft] = useState<BotsDraft | null>(null);
  const draft = onDraft ? (keptDraft ?? null) : ownDraft;
  const setDraft = onDraft ?? setOwnDraft;
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const canDrag = canStartRooms && (bots?.length ?? 0) >= ROOM_MIN_MEMBERS;

  const join = (...names: string[]) => {
    // A group chat begun, from a drop or a menu: the gestures' tip has done its job.
    retireTip("botsGestures");
    setDraft((current) => {
      if (current?.busy) return current;
      const base = current ?? {
        roomId: crypto.randomUUID(),
        members: [],
        name: "",
        busy: false,
      };
      return {
        ...base,
        members: addToDraft(base.members, ...names),
        error: undefined,
      };
    });
  };
  const leave = (name: string) =>
    setDraft((current) =>
      current && !current.busy
        ? { ...current, members: current.members.filter((m) => m !== name) }
        : current,
    );
  // Another dashboard's bot joins as your own other Hermes brings it.
  const farOf = (tile: MixedTile): FarMember | null => {
    if (tile.own || !onCreateFarDraft || !canStartRooms) return null;
    const far = farFor?.(tile.host, tile.bot.name);
    return far ? { key: tile.key, host: tile.host, bot: tile.bot, far } : null;
  };
  const farFits = (own: number, current: FarMember[], adding: FarMember[]) =>
    canAddFar(own, current.map((m) => m.far), adding.filter((m) => !current.some((c) => c.key === m.key)).map((m) => m.far), ROOM_MAX_MEMBERS);
  const joinMixed = (names: string[], far: FarMember[]) => {
    retireTip("botsGestures");
    setDraft((current) => {
      if (current?.busy) return current;
      const base = current ?? { roomId: crypto.randomUUID(), members: [], name: "", busy: false };
      const members = addToDraft(base.members, ...names);
      const kept = base.far ?? [];
      if (!farFits(members.length, kept, far)) return current;
      return { ...base, members, far: [...kept, ...far.filter((m) => !kept.some((k) => k.key === m.key))], error: undefined };
    });
  };
  const leaveFar = (key: string) =>
    setDraft((current) =>
      current && !current.busy ? { ...current, far: (current.far ?? []).filter((m) => m.key !== key) } : current,
    );

  const draftBots = draft
    ? draft.members
        .map((name) => bots?.find((b) => b.name === name))
        .filter((b): b is Bot => !!b)
    : [];
  const draftFar = draft?.far ?? [];
  const draftCount = draftBots.length + draftFar.length;
  const draftTitles = [...draftBots.map((b) => b.title), ...draftFar.map((m) => m.bot.title)];
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || draftCount < ROOM_MIN_MEMBERS || draft.busy) return;
    const name = draft.name.trim() || defaultRoomName(draftTitles);
    setDraft({ ...draft, busy: true, error: undefined });
    if (draftFar.length && onCreateFarDraft) {
      // A room with your other Hermes' bots starts as a draft they join by themselves.
      try {
        const outcome = await onCreateFarDraft(name, draftBots, draftFar.map((m) => m.far));
        setDraft(null);
        if (outcome === "sending") setActionError(t("Your Hermes is still sending the invites. The room shows under Group Chats once it has."));
      } catch (e) {
        setDraft((current) => (current ? { ...current, busy: false, error: e instanceof Error ? e.message : String(e) } : current));
      }
      return;
    }
    try {
      const room = await onCreateRoom(draft.roomId, name, draftBots);
      setDraft(null);
      onOpenRoom(room);
    } catch (e) {
      // Kept with the same room id, so a retry never makes a twin.
      setDraft((current) =>
        current
          ? {
              ...current,
              busy: false,
              error: e instanceof Error ? e.message : String(e),
            }
          : current,
      );
    }
  };

  const endDrag = () => {
    setDropTarget(null);
    setHeadingTarget(null);
  };
  /**
   * Whether `source` held over `target`'s face starts (or grows) a room:
   * two of this host's bots as before; one of this host's and another
   * dashboard's that your own other Hermes brings; or two of that one's
   * once a bot here is in the room being started.
   */
  const merging = (source: MixedTile, target: MixedTile): { names: string[]; far: FarMember[] } | null => {
    if (source.key === target.key || !canStartRooms) return null;
    if (source.own && target.own) return canDrag ? { names: [target.bot.name, source.bot.name], far: [] } : null;
    const names = [source, target].filter((tile) => tile.own).map((tile) => tile.bot.name);
    const far = [source, target].filter((tile) => !tile.own).map(farOf);
    if (far.some((m) => !m)) return null;
    const members = addToDraft(draft?.members ?? [], ...names);
    return farFits(members.length, draft?.far ?? [], far as FarMember[]) ? { names, far: far as FarMember[] } : null;
  };
  const tileOf = (key: string | null) => (key ? tiles.find((tile) => tile.key === key) ?? null : null);
  // A group chat's tile dragged among the others takes its place, as a bot does.
  const roomIds = (rooms ?? []).map((room) => room.roomId);
  const canMoveRooms = !!onMoveRoom && roomIds.length > 1;
  /** Whether a bot's tile can be picked up: to move it, or to start a room with it. */
  const liftable = (tile: MixedTile) => canMove || (canStartRooms && (tile.own ? canDrag || !!onCreateFarDraft : !!farOf(tile)));
  /**
   * Where a drag is over (Sortable.tsx's areas): a bot over another's face
   * starts a room with it, over a heading files it there, over the room
   * being started joins it; anywhere else it takes a place among the tiles
   * of its own kind, the others sliding aside. A group chat files on a
   * heading, or takes another's place. Over one of those zones that can't
   * take it, the drag is over nothing, so letting go leaves things as they were.
   */
  const collide: CollisionDetection = (args) => {
    const kind = (args.active.data.current as { kind?: string } | undefined)?.kind;
    const source = kind === "bot" ? tileOf(String(args.active.id)) : null;
    const zone = (id: UniqueIdentifier) => args.droppableContainers.find((c) => c.id === id)?.data.current as { zone?: string; key?: string; name?: string | null } | undefined;
    const zones = pointerWithin(args).filter(({ id }) => !!zone(id)?.zone);
    const special = zones.filter(({ id }) => {
      const z = zone(id);
      if (z?.zone === "face") {
        const target = tileOf(z.key ?? null);
        return !!source && !!target && !!merging(source, target);
      }
      if (z?.zone === "heading") return kind === "room" ? !!categories?.fileRoom : !!source && !!onEdit && !!categories && !sameCategory(source.bot.category?.name, z.name ?? null);
      if (z?.zone === "draft") return !!source?.own && canDrag;
      return false;
    });
    if (special.length) return [special[0]!];
    // Let go on a face, heading or draft that can't take it (a full room, its own category): nothing happens,
    // rather than the row under the pointer taking its place.
    if (zones.length) return [];
    const sortable = args.droppableContainers.filter(
      (c) =>
        (c.data.current as { kind?: string } | undefined)?.kind === kind &&
        (kind === "bot" ? canMove && pinnedKeys.has(String(c.id)) === pinnedKeys.has(String(args.active.id)) : canMoveRooms),
    );
    // The pinned tiles are a grid of one size; below them a bot is as tall as its workstreams make it.
    const inBand = !!source && pinnedKeys.has(source.key);
    return (kind === "bot" && !inBand ? nearestPlace : closestCenter)({ ...args, droppableContainers: sortable });
  };
  const dragOver = ({ over }: DragOverEvent) => {
    const z = over?.data.current as { zone?: string; key?: string; sectionKey?: string } | undefined;
    setDropTarget(z?.zone === "face" ? (z.key ?? null) : null);
    setHeadingTarget(z?.zone === "heading" ? (z.sectionKey ?? null) : null);
  };
  const dragEnd = ({ active, over }: DragEndEvent) => {
    endDrag();
    if (!over) return;
    const kind = (active.data.current as { kind?: string } | undefined)?.kind;
    const z = over.data.current as { zone?: string; key?: string; name?: string | null } | undefined;
    const moved = String(active.id);
    if (kind === "room") {
      if (z?.zone === "heading") categories?.fileRoom?.(moved, z.name ?? null);
      else if (over.id !== active.id && canMoveRooms) onMoveRoom?.(moved, String(over.id), roomIds);
      return;
    }
    const source = tileOf(moved);
    if (!source) return;
    if (z?.zone === "face") {
      const target = tileOf(z.key ?? null);
      const merge = target ? merging(source, target) : null;
      if (!merge) return;
      if (!merge.far.length && source.own) join(...merge.names);
      else joinMixed(merge.names, merge.far);
      return;
    }
    if (z?.zone === "heading") return fileTiles([source], z.name ?? null);
    if (z?.zone === "draft") return join(source.bot.name);
    if (over.id !== active.id && canMove) move(moved, String(over.id));
  };

  const openOrPick = (bot: Bot) => {
    if (!draft) return onOpen(bot);
    if (draft.members.includes(bot.name)) leave(bot.name);
    else join(bot.name);
  };

  // Categories: a heading over each one's bots, Other last (the phone's Bots Home, option A).
  const { folded, toggle: toggleFold } = useFoldedCategories();
  const filedRooms = categories?.rooms ?? {};
  const roomCategory = (roomId: string): string | null => filedRooms[roomId] ?? null;
  const roomsIn = (name: string | null) => (name && categories?.rooms ? (rooms ?? []).filter((room) => sameCategory(roomCategory(room.roomId), name)) : []);
  const sections = categories
    ? categorySections(band ? band.rest : tiles, categories.order, (tile) => tile.bot.category?.name, categories.rooms ? (rooms ?? []).flatMap((room) => (roomCategory(room.roomId) ? [roomCategory(room.roomId)!] : [])) : [])
    : null;
  const categoryNames = (sections ?? []).flatMap((section) => (section.name ? [section.name] : []));
  const [headingTarget, setHeadingTarget] = useState<string | null>(null);
  const fileTiles = (chosen: MixedTile[], name: string | null) => {
    if (!categories || !chosen.length) return;
    setMenu(null);
    setHeadingMenu(null);
    setBusy(true);
    setActionError(null);
    void categories
      .file(chosen, name)
      .then(setActionError)
      .finally(() => setBusy(false));
  };
  /** Every bot a rename or delete re-files, shown or hidden, on this host and each live combined one (refileTiles). */
  const fileable = refileTiles(
    tiles,
    (hidden ?? []).map((bot) => ({ key: mixed ? mixedBotKey(hostUrl!, bot.name) : bot.name, host: hostUrl ?? "", bot, own: true })),
    keptHostUrls,
    (url) => keptHiddenBots(url).map((o) => ({ key: mixedBotKey(o.host, o.bot.name), host: o.host, bot: o.bot, own: false })),
    hostUrl,
  );
  /** Every bot or room category, including categories whose bots are all pinned or hidden (for Manage Categories). */
  const manageableCategoryNames = categories
    ? categoryNamesOf(
        [
          ...fileable.map((tile) => tile.bot),
          ...Object.values(filedRooms).map((name) => ({ category: { id: "", name } })),
        ],
        categories.order,
      )
    : [];
  const newCategory = async (tile: MixedTile) => {
    setMenu(null);
    const name = cleanName(await askText(t("New Category"), "", { confirm: t("Create"), maxLength: 40 }));
    if (name) fileTiles([tile], name);
  };
  const renameCategory = async (old: string) => {
    setHeadingMenu(null);
    const name = cleanName(await askText(t("Rename Category"), old, { confirm: t("Save"), maxLength: 40 }));
    if (!name || name === old || !categories) return;
    categories.setOrder(renamingCategory(categories.order, old, name));
    categories.refileRooms?.(old, name);
    fileTiles(fileable.filter((tile) => sameCategory(tile.bot.category?.name, old)), name);
  };
  const deleteCategory = async (name: string) => {
    setHeadingMenu(null);
    if (!(await ask(`${t("Delete {name}?", { name })}\n\n${t("Its agents move to Other, and its group chats back to Group chats.")}`, { confirm: t("Delete Category"), destructive: true }))) return;
    categories?.refileRooms?.(name, null);
    fileTiles(fileable.filter((tile) => sameCategory(tile.bot.category?.name, name)), null);
  };
  const moveCategory = (name: string, by: -1 | 1) => {
    setHeadingMenu(null);
    categories?.setOrder(movingCategory(categories.order, name, by, categoryNames));
  };
  const categoryItems = (tile: MixedTile) => (
    <>
      <div className="menu-note bot-category-label" role="presentation">{t("Category")}</div>
      {categoryNames.map((name) => (
        <button key={name} role="menuitemradio" aria-checked={sameCategory(tile.bot.category?.name, name)} disabled={busy} onClick={() => fileTiles([tile], name)}>
          {sameCategory(tile.bot.category?.name, name) ? "✓ " : ""}{name}
        </button>
      ))}
      <button role="menuitem" disabled={busy} onClick={() => void newCategory(tile)}>
        {t("New Category…")}
      </button>
      {tile.bot.category ? (
        <button role="menuitem" disabled={busy} onClick={() => fileTiles([tile], null)}>
          {t("Remove from Category")}
        </button>
      ) : null}
      {/* Gated on onEdit to match the heading menu's own editability check and iOS canManageBots. */}
      {onEdit && manageableCategoryNames.length ? (
        <button role="menuitem" disabled={busy} onClick={() => { setMenu(null); setManagingCategories(true); }}>
          {t("Manage Categories…")}
        </button>
      ) : null}
    </>
  );
  const fileRoom = async (roomId: string, name: string | null | "new") => {
    setRoomMenu(null);
    const chosen = name === "new" ? cleanName(await askText(t("New Category"), "", { confirm: t("Create"), maxLength: 40 })) : name;
    if (name === "new" && !chosen) return;
    categories?.fileRoom?.(roomId, chosen);
  };
  /** The group chats drawn together with this one (its category's, or the uncategorised ones): Move Earlier and Later step among them. */
  const roomLine = (roomId: string): string[] => {
    const named = categories?.rooms ? roomCategory(roomId) : null;
    return (rooms ?? [])
      .filter((room) => (named ? sameCategory(roomCategory(room.roomId), named) : !(categories?.rooms && roomCategory(room.roomId))))
      .map((room) => room.roomId);
  };
  const stepRoom = (roomId: string, by: -1 | 1) => {
    const line = roomLine(roomId);
    const next = neighbour(line, roomId, by);
    setRoomMenu(null);
    if (next) onMoveRoom?.(roomId, next, line);
  };
  /** The disband being asked or run: a newer one, or its room leaving the list, ends it, so a late answer changes nothing. */
  const disbanding = useRef<{ roomId: string; host?: string; stop: AbortController } | null>(null);
  useEffect(() => {
    const pending = disbanding.current;
    if (!pending) return;
    const listed = pending.host
      ? [...otherRoomsBefore, ...otherRoomsAfter].some((other) => other.host === pending.host && other.kind === "room" && other.room.roomId === pending.roomId)
      : (rooms ?? []).some((room) => room.roomId === pending.roomId);
    if (!listed) pending.stop.abort();
  }, [rooms, otherRoomsBefore, otherRoomsAfter]);
  useEffect(() => () => disbanding.current?.stop.abort(), []);
  const disbandRoom = async (room: Room, host?: string) => {
    setRoomMenu(null);
    setFarRoomMenu(null);
    const disband = host
      ? otherRoomDisband && { warning: (r: Room) => otherRoomDisband.warning(host, r), run: (r: Room) => otherRoomDisband.run(host, r) }
      : roomDisband;
    if (!disband) return;
    disbanding.current?.stop.abort();
    const mine = { roomId: room.roomId, host, stop: new AbortController() };
    disbanding.current = mine;
    const current = () => disbanding.current === mine && !mine.stop.signal.aborted;
    // The name on one line, the same in the question and in a failure (another client can set one with line breaks).
    const shownName = room.name.replace(/\s+/g, " ");
    setActionError(null);
    try {
      const warning = await disband.warning(room);
      if (!current()) return;
      const title = t('Delete "{name}"?', { name: shownName });
      if (!(await ask(`${title}\n\n${warning}`, { confirm: t("Delete"), destructive: true, signal: mine.stop.signal }))) return;
      if (!current()) return;
      await disband.run(room);
    } catch (e) {
      if (current()) setActionError(t("Couldn’t delete {name}: {error}", { name: shownName, error: e instanceof Error ? e.message : String(e) }));
    } finally {
      if (disbanding.current === mine) disbanding.current = null;
    }
  };
  const menuRoom = roomMenu ? (rooms ?? []).find((room) => room.roomId === roomMenu.roomId) : undefined;
  // A room that leaves the list closes its menu, so no menu is left open on nothing.
  useEffect(() => {
    if (roomMenu && !menuRoom) setRoomMenu(null);
  }, [roomMenu, menuRoom]);
  const roomMenuEl = roomMenu && menuRoom ? (() => {
    const line = roomLine(menuRoom.roomId);
    const at = line.indexOf(menuRoom.roomId);
    const filed = !!categories?.fileRoom;
    // Three runs, a divider between each: the room's own items, its order, the destructive one.
    const top: ReactNode[] = [];
    const order: ReactNode[] = [];
    const end: ReactNode[] = [];
    if (onRoomSettings) {
      top.push(
        <button key="settings" role="menuitem" data-room-menu="settings" onClick={() => { setRoomMenu(null); onRoomSettings(menuRoom); }}>
          {t("Group Settings")}
        </button>,
      );
    }
    if (filed) {
      top.push(
        <Fragment key="category">
          <button role="menuitem" data-room-menu="category" aria-haspopup="menu" aria-expanded={!!roomMenu.sub} onClick={(e) => { e.stopPropagation(); setRoomMenu({ ...roomMenu, sub: !roomMenu.sub }); }}>
            {t("Category")} {roomMenu.sub ? "⌄" : "›"}
          </button>
          {roomMenu.sub ? (
            <div role="menu" aria-label={t("Category")} data-room-menu="category-items" className="row-submenu">
              {categoryNames.map((name) => (
                <button key={name} role="menuitemradio" data-room-menu="category-item" aria-checked={sameCategory(roomCategory(menuRoom.roomId), name)} onClick={() => void fileRoom(menuRoom.roomId, name)}>
                  {sameCategory(roomCategory(menuRoom.roomId), name) ? "✓ " : ""}{name}
                </button>
              ))}
              <button role="menuitem" data-room-menu="new-category" onClick={() => void fileRoom(menuRoom.roomId, "new")}>
                {t("New Category…")}
              </button>
              {roomCategory(menuRoom.roomId) ? (
                <button role="menuitem" data-room-menu="remove-category" onClick={() => void fileRoom(menuRoom.roomId, null)}>
                  {t("Remove from Category")}
                </button>
              ) : null}
              {onEdit && manageableCategoryNames.length ? (
                <button role="menuitem" data-room-menu="manage-categories" disabled={busy} onClick={() => { setRoomMenu(null); setManagingCategories(true); }}>
                  {t("Manage Categories…")}
                </button>
              ) : null}
            </div>
          ) : null}
        </Fragment>,
      );
    }
    if (canMoveRooms) {
      order.push(
        <Fragment key="reorder">
          <div className="menu-note bot-category-label" role="presentation">{t("Reorder Group Chats")}</div>
          <button role="menuitem" data-room-menu="move-earlier" disabled={at <= 0} onClick={() => stepRoom(menuRoom.roomId, -1)}>
            {t("Move Earlier")}
          </button>
          <button role="menuitem" data-room-menu="move-later" disabled={at < 0 || at >= line.length - 1} onClick={() => stepRoom(menuRoom.roomId, 1)}>
            {t("Move Later")}
          </button>
        </Fragment>,
      );
    }
    if (roomDisband) {
      end.push(
        <button key="disband" role="menuitem" data-room-menu="disband" className="danger" onClick={() => void disbandRoom(menuRoom)}>
          {t("Delete Group Chat")}
        </button>,
      );
    }
    const runs = [top, order, end].filter((run) => run.length);
    const rows = top.length + (order.length ? 3 : 0) + end.length + runs.length + (roomMenu.sub ? categoryNames.length + 2 + (onEdit && manageableCategoryNames.length ? 1 : 0) : 0);
    return (
      <div className="host-menu row-menu" role="menu" aria-label={menuRoom.name} data-room-menu="menu" style={{ left: Math.min(roomMenu.x, window.innerWidth - 200), top: Math.max(8, Math.min(roomMenu.y, window.innerHeight - 36 * rows)) }}>
        {runs.flatMap((run, i) => (i ? [<div key={`sep${i}`} className="host-menu-sep" role="separator" />, ...run] : run))}
      </div>
    );
  })() : null;
  const farMenuRoom = farRoomMenu
    ? [...otherRoomsBefore, ...otherRoomsAfter].find((other) => other.host === farRoomMenu.host && other.kind === "room" && other.room.roomId === farRoomMenu.roomId)
    : undefined;
  // Its room gone (the host dropped, the room disbanded): the menu closes, so it can't come back by itself on a reconnect.
  useEffect(() => {
    if (farRoomMenu && !farMenuRoom) setFarRoomMenu(null);
  }, [farRoomMenu, farMenuRoom]);
  const farRoomMenuEl = farRoomMenu && farMenuRoom?.kind === "room" ? (
    <div className="host-menu row-menu" role="menu" aria-label={farMenuRoom.room.name} data-room-menu="menu" style={{ left: Math.min(farRoomMenu.x, window.innerWidth - 200), top: Math.max(8, Math.min(farRoomMenu.y, window.innerHeight - 44)) }}>
      <button role="menuitem" data-room-menu="disband" className="danger" onClick={() => void disbandRoom(farMenuRoom.room, farMenuRoom.host)}>
        {t("Delete Group Chat")}
      </button>
    </div>
  ) : null;
  const headingMenuEl = headingMenu ? (() => {
    const at = categoryNames.findIndex((name) => sameCategory(name, headingMenu.name));
    const left = Math.max(8, Math.min(headingMenu.fromRight ? headingMenu.x - 180 : headingMenu.x, window.innerWidth - 200));
    return (
      <div className="host-menu row-menu" role="menu" aria-label={headingMenu.name} style={{ left, top: Math.max(8, Math.min(headingMenu.y, window.innerHeight - 160)) }}>
        <button role="menuitem" disabled={busy} onClick={() => void renameCategory(headingMenu.name)}>
          {t("Rename…")}
        </button>
        <button role="menuitem" disabled={at <= 0} onClick={() => moveCategory(headingMenu.name, -1)}>
          {t("Move Earlier")}
        </button>
        <button role="menuitem" disabled={at < 0 || at >= categoryNames.length - 1} onClick={() => moveCategory(headingMenu.name, 1)}>
          {t("Move Later")}
        </button>
        <button role="menuitem" className="danger" disabled={busy} onClick={() => void deleteCategory(headingMenu.name)}>
          {t("Delete Category")}
        </button>
      </div>
    );
  })() : null;
  /** Whether the tile's Bot Chat is the one on screen. */
  const tileOpen = (tile: MixedTile) =>
    (side.openHost ? !tile.own && tile.host === side.openHost : tile.own) &&
    !side.openRoomId &&
    !!side.openProfile &&
    side.openProfile.toLowerCase() === tile.bot.name.toLowerCase();
  /** A category's heading: a click folds it; folded, its faces small and what its bots wait on you for. A bot dropped on it files there. */
  const heading = (section: CategorySection<MixedTile>) => {
    const isFolded = !sectionOpen(folded, section.key, searching ? botQuery : "");
    const waiting = isFolded
      ? section.items.reduce((sum, tile) => sum + (workOf(tile)?.needsYou ?? 0), 0)
      : 0;
    // Folded, a heading wears the dot for what it hides (GLM, desktop#2005), as the chat list's do.
    const unreadInside = isFolded
      && (section.items.some((tile) => !tileOpen(tile) && (botUnread?.(tile) ?? false))
        || roomsIn(section.name).some((room) => !(!side.openHost && side.openRoomId === room.roomId) && (roomUnread?.(room) ?? false)));
    const title = section.name ?? t("Other");
    const editable = !!(section.name && onEdit && categories);
    const menuOpen = !!(section.name && headingMenu && sameCategory(headingMenu.name, section.name));
    return (
      <DropZone
        id={`heading:${section.key}`}
        data={{ zone: "heading", name: section.name, sectionKey: section.key }}
        className={`bot-side-section-head bot-category-head${headingTarget === section.key ? " drop-target" : ""}`}
        onContextMenu={
          editable
            ? (e) => {
                e.preventDefault();
                setMenu(null);
                setRoomMenu(null);
                setFarRoomMenu(null);
                setHeadingMenu({ name: section.name!, x: e.clientX, y: e.clientY });
              }
            : undefined
        }
      >
        <button
          className="bot-category-toggle"
          aria-expanded={!isFolded}
          onClick={() => toggleFold(section.key)}
        >
          <Icon name={isFolded ? "chevron" : "chevronDown"} />
          <h2>{title}</h2>
          <span className="bot-category-count">{section.items.length + roomsIn(section.name).length}</span>
        </button>
        {isFolded ? (
          <span className="bot-category-faces" aria-hidden="true">
            {section.items.slice(0, 4).map((tile) => (
              <BotAvatar key={tile.key} bot={tile.bot} size={16} host={tile.own ? undefined : tile.host} />
            ))}
          </span>
        ) : null}
        {waiting ? <span className="bot-category-waiting" title={t("Needs you")}>{waiting}</span> : null}
        {unreadInside ? <span className="unread-dot bot-category-unread" role="img" aria-label={t("Unread")} /> : null}
        {editable ? (
          <button
            type="button"
            className="sect-more bot-category-more"
            aria-label={t("More")}
            title={t("More")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(null);
              setRoomMenu(null);
              const box = e.currentTarget.getBoundingClientRect();
              setHeadingMenu((current) =>
                current && sameCategory(current.name, section.name!)
                  ? null
                  : { name: section.name!, x: box.right, y: box.bottom + 4, fromRight: true },
              );
            }}
          >
            <Icon name="more" />
          </button>
        ) : null}
      </DropZone>
    );
  };

  const draftForm = draft ? (
        <DropForm className="room-draft" onSubmit={create}>
          <div className="room-draft-faces">
            {draftBots.map((bot) => (
              <button
                key={bot.name}
                type="button"
                className="draft-face"
                title={t('Take {name} out', { name: bot.title })}
                onClick={() => leave(bot.name)}
                disabled={draft.busy}
              >
                <BotAvatar bot={bot} size={36} />
                <span className="draft-x" aria-hidden="true">
                  <Icon name="close" />
                </span>
              </button>
            ))}
            {draftFar.map((member) => {
              const badge = badgeFor?.(member.host) ?? null;
              return (
                <button
                  key={member.key}
                  type="button"
                  className="draft-face"
                  title={t('Take {name} out', { name: member.bot.title })}
                  onClick={() => leaveFar(member.key)}
                  disabled={draft.busy}
                >
                  <BotAvatar bot={member.bot} size={36} host={member.host} />
                  {badge ? <span className="draft-badge"><HostBadgeMark badge={badge} /></span> : null}
                  <span className="draft-x" aria-hidden="true">
                    <Icon name="close" />
                  </span>
                </button>
              );
            })}
            <span className="meta">
              {draftCount < ROOM_MIN_MEMBERS
                ? t('Drop or click one more agent.')
                : draftCount >= ROOM_MAX_MEMBERS
                  ? t('Six is the most a room holds.')
                  : t('Click or drop more agents to add them.')}
            </span>
          </div>
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder={
              draftCount
                ? defaultRoomName(draftTitles)
                : t('Room name')
            }
            aria-label={t('Group chat name')}
            disabled={draft.busy}
            autoFocus
          />
          <div className="room-draft-actions">
            {draft.error ? (
              <span className="draft-error">{draft.error}</span>
            ) : null}
            <button
              type="button"
              className="secondary"
              onClick={() => setDraft(null)}
              disabled={draft.busy}
            >
              {t('Cancel')}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={draftCount < ROOM_MIN_MEMBERS || draft.busy}
            >
              {draft.busy ? t('Creating…') : t('Create')}
            </button>
          </div>
        </DropForm>
      ) : null;
  // A bot's menu: the same items for every bot, this dashboard's or another combined dashboard's; a far bot's
  // actions go to its own host (`menuHost`). Only Share with a guest depends on the bot's host serving guests.
  const menuHostFor = (tile?: MixedTile) => (tile && !tile.own ? tile.host : undefined);
  const menuEl = menu && onEdit ? (() => {
    const host = menuHostFor(menu.tile);
    const tileHost = menu.tile?.host ?? hostUrl ?? "";
    const canShare = !!shareWithGuest?.hosts.has(tileHost);
    const windowable = !!openInWindow && !!menu.bot.botChatId;
    const rows =
      1 +
      (windowable ? 1 : 0) +
      (canShare ? 1 : 0) +
      (canMove && menu.tile ? 2 : 0) +
      (onAction ? 3 + (canDelete(menu.bot) ? 1 : 0) : 0) +
      (categories ? categoryNames.length + 3 + (manageableCategoryNames.length ? 1 : 0) : 0);
    return (
      <div
        className="host-menu row-menu"
        role="menu"
        style={{
          left: Math.min(menu.x, window.innerWidth - 200),
          top: Math.max(8, Math.min(menu.y, window.innerHeight - 36 * rows)),
        }}
      >
        {openInWindow && windowable ? (
          <button role="menuitem" data-bot-menu="window" onClick={() => openInWindow.open(menu.bot, host)}>
            {openInWindow.shown(menu.bot) ? t("Show Window") : t("Open in New Window")}
          </button>
        ) : null}
        <button role="menuitem" data-bot-menu="edit" onClick={() => onEdit(menu.bot, host)}>
          {t("Edit Agent")}
        </button>
        {shareWithGuest && canShare ? (
          <button role="menuitem" data-bot-menu="share" onClick={() => { setMenu(null); shareWithGuest.open(menu.bot, tileHost); }}>
            {t("Share with a guest")}
          </button>
        ) : null}
        {canMove && menu.tile ? (
          <>
            <button role="menuitem" data-bot-menu="earlier" disabled={!step(menu.tile, -1)} onClick={() => step(menu.tile!, -1)?.()}>
              {t("Move Earlier")}
            </button>
            <button role="menuitem" data-bot-menu="later" disabled={!step(menu.tile, 1)} onClick={() => step(menu.tile!, 1)?.()}>
              {t("Move Later")}
            </button>
          </>
        ) : null}
        {onAction ? (
          <>
            <button role="menuitem" data-bot-menu="pin" disabled={busy} onClick={() => act(menu.bot.pinned ? "unpin" : "pin", menu.bot, host)}>
              {menu.bot.pinned ? t("Unpin") : t("Pin")}
            </button>
            <button role="menuitem" data-bot-menu="duplicate" disabled={busy} onClick={() => act("duplicate", menu.bot, host)}>
              {t("Duplicate")}
            </button>
            <button role="menuitem" data-bot-menu="hide" disabled={busy} onClick={() => act("hide", menu.bot, host)}>
              {t("Hide")}
            </button>
            {canDelete(menu.bot) ? (
              <button role="menuitem" data-bot-menu="delete" className="danger" disabled={busy} onClick={() => act("delete", menu.bot, host)}>
                {t("Delete Agent")}
              </button>
            ) : null}
          </>
        ) : null}
        {categories && menu.tile ? categoryItems(menu.tile) : null}
      </div>
    );
  })() : headingMenuEl ?? roomMenuEl ?? farRoomMenuEl;

  const roomRow = (key: string, faces: ReactNode, name: string, line: string | null, onClick: () => void, extra?: { className?: string; current?: boolean; waiting?: boolean; sorts?: boolean; unread?: boolean; onContextMenu?: (e: MouseEvent) => void }) => (
    <SortableButton
      key={key}
      id={extra?.sorts ? key : `still:${key}`}
      data={{ kind: extra?.sorts ? "room" : "still" }}
      disabled={!extra?.sorts}
      data-motion-key={key}
      className={`row bot-side-bot bot-side-room${extra?.className ? ` ${extra.className}` : ""}`}
      aria-current={extra?.current ? "true" : undefined}
      onClick={onClick}
      onContextMenu={extra?.onContextMenu}
    >
      <span className="bot-side-face">
        {faces}
        {extra?.unread && !extra.current ? <span className="unread-dot bot-unread-dot" role="img" aria-label={t("Unread")} /> : null}
      </span>
      <span className="bot-side-text">
        <span className="row-title">{name}</span>
        {line ? <span className={`meta${extra?.waiting ? " agent-side-pill needs" : ""}`}>{line}</span> : null}
      </span>
    </SortableButton>
  );
  /** One of this host's group chats; its right-click menu opens its settings, files it under a category, moves it earlier or later and disbands it; a drag moves it among the others too. */
  const ownRoomRow = (room: Room) =>
    canMoveRooms ? (
      <SortableContext key={room.roomId} items={roomIds} strategy={verticalListSortingStrategy}>
        {ownRoomRowButton(room)}
      </SortableContext>
    ) : (
      ownRoomRowButton(room)
    );
  const ownRoomRowButton = (room: Room) =>
    roomRow(
      room.roomId,
      <RoomFaces room={room} bots={bots ?? []} size={22} looks={room.linked ? roomLooks?.[room.roomId] : undefined} />,
      room.name,
      room.updatedAt ? timeLabel(room.updatedAt) : null,
      () => onOpenRoom(room),
      {
        current: !side.openHost && side.openRoomId === room.roomId,
        sorts: canMoveRooms,
        unread: roomUnread?.(room),
        onContextMenu: categories?.fileRoom || onRoomSettings || roomDisband || canMoveRooms
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu(null);
              setHeadingMenu(null);
              setFarRoomMenu(null);
              setRoomMenu({ roomId: room.roomId, x: e.clientX, y: e.clientY });
            }
          : undefined,
      },
    );
  const glyph = (name: Parameters<typeof Icon>[0]["name"]) => (
    <span className="invite-glyph bot-side-glyph" aria-hidden="true">
      <Icon name={name} />
    </span>
  );
  /** Another combined host's group chat: badged, a tap opens it in place (docked) while that host is kept. */
  const otherRoomRow = (other: OtherRoom) => {
    const room = other.kind === "room" ? other.room : copyRoom(other.copy);
    const badge = badgeFor?.(other.host) ?? null;
    return roomRow(
      `${other.host}\u0000${other.kind === "room" ? other.room.roomId : other.copy.id}`,
      <>
        {/* No looks: another host's room looks aren't read, as on the phone (CombinedRoomIcon), so its tile draws that host's bots and not other people's agents. */}
        <RoomFaces room={room} bots={otherBots.filter((o) => o.host === other.host).map((o) => o.bot)} size={22} host={other.host} />
        {badge ? <span className="bot-tile-badge">{<HostBadgeMark badge={badge} />}</span> : null}
      </>,
      room.name,
      other.kind === "copy" ? copyLine(other.copy) : room.updatedAt ? timeLabel(room.updatedAt) : null,
      () => onOpenOtherRoom?.(other),
      {
        className: other.kind === "copy" && isOver(other.copy) ? "over" : undefined,
        current: side.openHost === other.host && side.openRoomId === room.roomId,
        unread: other.kind === "room" ? roomUnread?.(other.room, other.host) : false,
        onContextMenu:
          other.kind === "room" && otherRoomDisband?.hosts.has(other.host)
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu(null);
                setHeadingMenu(null);
                setRoomMenu(null);
                setFarRoomMenu({ host: other.host, roomId: other.room.roomId, x: e.clientX, y: e.clientY });
              }
            : undefined,
      },
    );
  };
  /** The rows under a bot: its workstreams, or the ones a search found. None while a group chat is being started, when the list picks its bots. */
  const sideOf = (tile: MixedTile): SideWork | null => {
    if (!onOpenWork || draft) return null;
    const chats = workOf(tile)?.chats ?? [];
    const named = foundWork(tile);
    if (named.length) return { rows: named.slice(0, SIDE_MOST), finished: 0, more: Math.max(0, named.length - SIDE_MOST) };
    const open = tileOpen(tile);
    return sideWork(chats, { open, onScreen: open ? side.openWork : null });
  };
  const sideRows = (tile: MixedTile, kids = sideOf(tile), withFace = false) => {
    const face = withFace ? <BotAvatar bot={tile.bot} size={18} host={tile.own ? undefined : tile.host} /> : undefined;
    // The Workstreams guide's examples, under a bot with no work of its own yet.
    const example = tile.own && tileOpen(tile) && !kids?.rows.length ? <ExampleRows key={`example:${tile.key}`} bot={tile.bot.name} face={face} /> : null;
    return kids ? (
      <Fragment key={`work:${tile.key}`}>
      <BotSideWork
        side={kids}
        chats={workOf(tile)?.chats ?? []}
        botName={tile.bot.title}
        face={face}
        openIds={tileOpen(tile) ? (side.openIds ?? []) : []}
        onOpen={(chat) => onOpenWork?.(tile, chat)}
        onAll={() => onAllWork?.(tile)}
        motionKey={withFace ? `work:${tile.key}` : undefined}
        open={tile.own && tileOpen(tile)}
      />
      {example}
      </Fragment>
    ) : null;
  };
  /** A bot's row; `pinned`: its larger tile in the Pinned band, its face, name and state under it. */
  const botRow = (tile: MixedTile, pinned = false) => {
    const { bot } = tile;

    const kids = sideOf(tile);
    // On one of its workstreams, that one's row is marked, not the bot's, whose row is its Bot Chat; neither while a search leaves it out.
    const onWork = tileOpen(tile) && !!onOpenWork && (!!side.openWork || isItsWork(workOf(tile), side.openIds ?? []));
    const open = tileOpen(tile) && !onWork;
    const picked = tile.own ? (draft?.members.includes(bot.name) ?? false) : draftFar.some((m) => m.key === tile.key);
    const pill = workPill(workOf(tile));
    const badge = tile.own ? ownBadge : (badgeFor?.(tile.host) ?? null);
    // At work: a ring on the face, and its last line shimmering under the name (Eric, 2026-11-26). Needs you keeps its words.
    const botWork = workOf(tile);
    const needs = pill?.needs ? botWork!.needsYou : 0;
    // What waits on you is named right under its row, so the row has its last message, as drawn, and not the same words again
    // (Eric's locked drawing, 2026-12-23). A question asked in the Bot Chat has no row of its own, and keeps them.
    const needsBelow = !pinned && needs > 0 && (kids?.rows.filter((chat) => chat.tone === "needs").length ?? 0) >= needs;
    // Workstreams that only wait on their own jobs aren't at work: no ring, and the words stay still.
    const busy = !needs && ((!!pill && !pill.waits) || (tile.own && runningProfiles.has(bot.name)));
    const waits = !!pill?.waits && !busy;
    const status = pill && (!pill.waits || waits) ? pill.text : busy ? t("Working") : null;
    const places = botWork?.capacity ? capacityText(botWork.capacity) : null;
    // A reply not seen yet (hermes-conduit issue 4349): a gold dot where nothing needs you.
    const unread = !needs && !open && (botUnread?.(tile) ?? false);
    // The step it's on: the open chat's live step, else another chat's (the plugin's live steps), else its workstream's; never the chat's last message (Eric, 2026-11-26).
    const doingNow =
      (tile.own && liveDoing?.bot.toLowerCase() === bot.name.toLowerCase() ? liveDoing.text : null) || (tile.own ? otherChatsDoing?.get(bot.name) : null) || botWork?.doing || null;
    const row = {
      className: `row bot-side-bot${pinned ? " bot-side-pin" : ""}${open ? " open" : ""}${picked ? " picked" : ""}${dropTarget === tile.key ? " drop-target" : ""}`,
      "aria-current": open ? ("true" as const) : undefined,
      "aria-pressed": picked || undefined,
      title: status || places ? [bot.title, status, places].filter(Boolean).join(" · ") : undefined,
      // Without it a screen reader gets the whole tooltip, the row's own words again.
      "aria-description": places ?? undefined,
      onClick: () => {
        // From a look inside one of the guide's examples, back to the bot's chat.
        openExample(null);
        if (tile.own) return openOrPick(bot);
        const far = draft ? farOf(tile) : null;
        if (!far) return onOpenOther?.({ host: tile.host, bot });
        if (draftFar.some((m) => m.key === tile.key)) leaveFar(tile.key);
        else joinMixed([], [far]);
      },
      onContextMenu: openMenu?.(bot, tile),
    };
    const inside = (
      <>
        <FaceDrop tileKey={tile.key} center={pinned}>
          <BotAvatar bot={bot} size={pinned ? 52 : 30} moving host={tile.own ? undefined : tile.host} />
          {needs || busy ? <WorkRing needs={needs} bot={bot.name} /> : null}
          <FacePet profile={bot.name} host={tile.own ? undefined : tile.host} height={pinned ? 30 : 20} activity={{ needsYou: needs > 0, running: busy, doing: doingNow }} />
          {dropTarget === tile.key ? (
            <span className="drop-plus" aria-hidden="true">
              <Icon name="plus" />
            </span>
          ) : null}
          {badge ? <span className="bot-tile-badge">{<HostBadgeMark badge={badge} />}</span> : null}
          {unread ? <span className="unread-dot bot-unread-dot" role="img" aria-label={t("Unread")} /> : null}
        </FaceDrop>
        {pinned ? (
          <span className="bot-side-text">
            {/* The whole name on up to two lines, broken only between words, a word too wide for the tile
                shrinking to fit; the state on one line, a little smaller before any "…" (issue 4023). */}
            <FitText className="row-title" text={bot.title} min={0.7} />
            {status ? <FitText className={waits ? "meta" : `meta bot-side-pill${needs ? " needs" : ""}`} text={status} min={0.8} /> : null}
          </span>
        ) : (
        <span className="bot-side-text">
          <span className="row-title">
            {bot.pinned ? (
              <span className="pin" aria-label={t("Pinned")}>
                •{" "}
              </span>
            ) : null}
            {bot.title}
          </span>
          {needs && !needsBelow ? (
            <span className="meta bot-side-pill needs">{pill!.text}</span>
          ) : busy ? (
            <>
              {/* What it's doing now, else Working, after an orb of what kind of step it is. */}
              <span className="meta bot-side-working">
                <Orb state={orbForDoing(doingNow)} />
                <span className="bot-side-doing">{doingNow || t("Working")}</span>
              </span>
              {doingNow ? <span className="sr-only">{status}</span> : null}
            </>
          ) : waits ? (
            <span className="meta">{status}</span>
          ) : bot.lastLine ? (
            <span className="meta">{bot.lastLine}</span>
          ) : null}
        </span>
        )}
        {/* When it last talked, and what waits on you, at the row's end (issue 3845, as the phone's list). */}
        {!pinned && (bot.lastActive || needs) ? (
          <span className="bot-side-end">
            {bot.lastActive ? <span className="meta row-time">{timeLabel(bot.lastActive)}</span> : null}
            {needs ? (
              <span className="bot-side-count" aria-hidden="true">
                {needs}
              </span>
            ) : null}
          </span>
        ) : null}
      </>
    );
    // A pinned tile has no room under it: its workstreams follow the band.
    if (pinned)
      return (
        <SortableButton key={tile.key} id={tile.key} data={{ kind: "bot" }} disabled={!liftable(tile)} data-motion-key={tile.key} {...row}>
          {inside}
        </SortableButton>
      );
    return (
      <SortableBlock key={tile.key} id={tile.key} data={{ kind: "bot" }} disabled={!liftable(tile)} data-motion-key={tile.key} className="bot-side-block">
        {({ listeners, dragging }) => (
          <>
            <button {...row} className={dragging ? `${row.className} dragging` : row.className} {...listeners}>
              {inside}
            </button>
            {sideRows(tile, kids)}
          </>
        )}
      </SortableBlock>
    );
  };

  const otherRooms = [...otherRoomsBefore, ...otherRoomsAfter];
  // The bots in the order they're drawn, so the others slide the way they're laid out.
  const sortedKeys = sections ? sections.flatMap((section) => (sectionOpen(folded, section.key, searching ? botQuery : "") ? section.items.map((tile) => tile.key) : [])) : listTiles.map((tile) => tile.key);
  // A pinned tile moves across its band's rows and columns; a row only up and down.
  const keepAxis: Modifier = (args) => (args.active && pinnedKeys.has(String(args.active.id)) ? args.transform : onlyVertical(args));
  // A tap on another dashboard's group chat draws the window afresh: the list opens where it was.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => botSideScroll.opened(), []);
  useLayoutEffect(() => {
    if (scroller.current) botSideScroll.drew(scroller.current);
  });
  // A bot that starts working, or a group chat with news, glides up to its new place.
  useListMotion(scroller);
  // Other hosts' group chats, and this host's copies (one may wait for your
  // approval), show though this host's rooms aren't read (or can't be).
  const showRooms =
    otherRooms.length > 0 ||
    (copies?.length ?? 0) > 0 ||
    (!!rooms &&
      (rooms.length > 0 || canDrag || !!onNewGroup || (invites?.length ?? 0) > 0 || (copies?.length ?? 0) > 0 || (drafts?.length ?? 0) > 0));
  return (
    <section className={`chatlist bot-side${draft ? " drafting" : ""}`} aria-label={t("Agents")}>
      <div className="chatlist-head bot-side-head">
        <h1>{t("Agents")}</h1>
        <div className="chatlist-search bot-side-search" onMouseDown={(e) => e.currentTarget.querySelector("input")?.focus()}>
          <Icon name="search" />
          <input aria-label={t("Search agents")} value={botQuery} onChange={(e) => setBotQuery(e.target.value)} placeholder={t("Search agents")} />
          {searching ? (
            <button className="chatlist-search-clear" aria-label={t("Clear search")} title={t("Clear search")} onClick={() => setBotQuery("")}>
              <Icon name="close" />
            </button>
          ) : null}
        </div>
        {onNewBot ? (
          <button className="round" aria-label={t("New Agent")} title={t("New Agent")} onClick={onNewBot} disabled={busy}>
            <Icon name="plus" />
          </button>
        ) : null}
        {onHide ? <HideListButton onHide={onHide} /> : null}
      </div>
      {notice || actionError ? (
        <p className="error-text bots-notice bot-side-notice" role="alert">
          {actionError ?? notice}{" "}
          {!actionError && onDismissNotice ? (
            <button className="link" onClick={onDismissNotice}>
              {t("OK")}
            </button>
          ) : null}
        </p>
      ) : null}
      <AvatarShapeTip wanted={tiles.length > 0 && !searching} onOpenAppearance={onOpenAppearance} />
      <DragArea
        collisionDetection={collide}
        modifiers={[keepAxis]}
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={({ active }) => {
          setMenu(null);
          // A bot picked up: the gestures' tip has done its job.
          if ((active.data.current as { kind?: string } | undefined)?.kind === "bot") retireTip("botsGestures");
        }}
        onDragOver={dragOver}
        onDragEnd={dragEnd}
        onDragCancel={endDrag}
      >
      <SortableContext items={sortedKeys} strategy={verticalListSortingStrategy}>
      <div
        ref={scroller}
        className="chatlist-scroll"
        onScroll={(e) => botSideScroll.scrolled(e.currentTarget)}
        onWheel={() => botSideScroll.touched()}
        onPointerDown={() => botSideScroll.touched()}
        onKeyDown={() => botSideScroll.touched()}
      >
        {bots === null && !error ? <div className="empty">{t("Loading your agents…")}</div> : null}
        {error ? <div className="empty">{t("Couldn’t load your agents: {error}", { error })}</div> : null}
        {searching && !foundTiles.length && !foundHidden.length ? <div className="empty">{t("No agents match")}</div> : null}
        {band ? (
          <div className="bot-side-pins" role="group" aria-label={t("Pinned")}>
            <div className="bot-side-section-head">
              <h2>{t("Pinned")}</h2>
            </div>
            <SortableContext items={band.pinned.map((tile) => tile.key)} strategy={rectSortingStrategy}>
              <div className="bot-side-pin-grid">{band.pinned.map((tile) => botRow(tile, true))}</div>
            </SortableContext>
            {band.pinned.map((tile) => sideRows(tile, undefined, true))}
          </div>
        ) : null}
        {band && !sections ? (
          <div className="bot-side-section-head bot-side-all">
            <h2>{t("All agents")}</h2>
          </div>
        ) : null}
        {sections
          ? sections
              .map((section) => ({ ...section, items: section.items.filter(foundTile) }))
              .filter((section) => !searching || section.items.length || roomsIn(section.name).length)
              .map((section) => (
              <Fragment key={section.key}>
                {heading(section)}
                {sectionOpen(folded, section.key, searching ? botQuery : "") ? section.items.map((tile) => botRow(tile)) : null}
                {sectionOpen(folded, section.key, searching ? botQuery : "") ? roomsIn(section.name).map(ownRoomRow) : null}
              </Fragment>
            ))
          : listTiles.map((tile) => botRow(tile))}
        {/* Under the bots, as the phone's Bots Home has it; not while searching, when nothing drags, nor while a group chat is being started. */}
        {/* Its first line is the right-click menu, there only while the bots can be edited. */}
        <BotsGesturesTip wanted={!!onEdit && tiles.length > 1 && !searching && !draft && (canMove || canDrag)} rooms={canDrag} />
        {showRooms ? (
          <div className="bot-side-section" role="group" aria-label={t("Group chats")}>
            <div className="bot-side-section-head">
              <h2>{t("Group chats")}</h2>
              {onNewGroup ? (
                <button className="round small" aria-label={t("New Group Chat")} title={t("New Group Chat")} onClick={onNewGroup}>
                  <Icon name="plus" />
                </button>
              ) : null}
            </div>
            {rooms?.length === 0 && otherRooms.length === 0 && !draft && canDrag ? <p className="meta hint bot-side-hint">{t("Drag one agent onto another to start a group chat.")}</p> : null}
            {otherRoomsBefore.map(otherRoomRow)}
            {(drafts ?? []).map((d) => roomRow(d.id, glyph(d.status === "ended" ? "bell" : "clock"), d.name, draftLine(d), () => onOpenDraft?.(d), { className: `draft-tile ${d.status}` }))}
            {(copies ?? []).map((copy) =>
              roomRow(
                copy.id,
                <RoomFaces room={copyRoom(copy)} bots={bots ?? []} size={22} looks={roomLooks?.[copy.roomId]} />,
                copy.name,
                copiesWaiting?.has(copy.id) ? t("Approval needed") : copyLine(copy),
                () => onOpenCopy?.(copy),
                { className: isOver(copy) ? "over" : undefined, current: !side.openHost && side.openRoomId === copy.roomId, waiting: copiesWaiting?.has(copy.id) },
              ),
            )}
            {(invites ?? [])
              .filter((invite) => !copies?.some((c) => c.id === invite.id))
              .map((invite) =>
                roomRow(
                  invite.id,
                  glyph(invite.status === "waiting" ? "envelope" : invite.status === "joined" ? "clock" : invite.status === "started" ? "check" : "bell"),
                  invite.name,
                  inviteRowLine(invite),
                  () => onOpenInvite?.(invite),
                  { className: `invite-tile ${invite.status}`, waiting: invite.status === "waiting" },
                ),
              )}
            {(rooms ?? []).filter((room) => !sections || !categories?.rooms || !roomCategory(room.roomId)).map(ownRoomRow)}
            {otherRoomsAfter.map(otherRoomRow)}
            {draft ? (
              <div className="row bot-side-bot bot-side-room starting" aria-label={t("Group chat being started")}>
                <span className="bot-side-face">
                  <RoomFaces room={{ members: draft.members.map((m) => ({ memberId: m, profile: m })) }} bots={bots ?? []} size={22} />
                </span>
                <span className="bot-side-text">
                  <span className="row-title">{draft.name.trim() || t("New room")}</span>
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
        {foundHidden.length > 0 ? (
          <div className="bot-side-section bots-hidden">
            <button className="link bot-side-hidden" aria-expanded={showHidden || searching} disabled={searching} onClick={() => !searching && setShowHidden(!showHidden)}>
              {t("Hidden")} ({foundHidden.length})
            </button>
            {showHidden || searching
              ? foundHidden.map((bot) => (
                  <div key={bot.name} className="row bot-side-bot hidden-row">
                    <span className="bot-side-face">
                      <BotAvatar bot={bot} size={30} moving />
                    </span>
                    <span className="bot-side-text">
                      <span className="row-title">{bot.title}</span>
                    </span>
                    {onAction ? (
                      <button className="secondary" disabled={busy} onClick={() => act("show", bot)}>
                        {t("Unhide")}
                      </button>
                    ) : null}
                  </div>
                ))
              : null}
          </div>
        ) : null}
      </div>
      </SortableContext>
      {draftForm}
      </DragArea>
      {menuEl}
      {managingCategories && categories ? (
        <ManageCategoriesSheet
          names={manageableCategoryNames}
          busy={busy}
          onRename={renameCategory}
          onDelete={deleteCategory}
          onClose={() => setManagingCategories(false)}
        />
      ) : null}
    </section>
  );

}

/** A bot's face: dropping another bot here starts a room with both (BotsHome's collide). */
function FaceDrop({ tileKey, center = false, children }: { tileKey: string; center?: boolean; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `face:${tileKey}`, data: { zone: "face", key: tileKey } });
  // A pinned tile's face is most of the tile: only its middle starts a room, so a tile let go on
  // the rest of it takes that place, as a row does beside a row's small face.
  if (center)
    return (
      <span className="bot-side-face bot-tile-face">
        {children}
        <span ref={setNodeRef} className="bot-side-face-core" aria-hidden="true" />
      </span>
    );
  return (
    <span ref={setNodeRef} className="bot-side-face bot-tile-face">
      {children}
    </span>
  );
}

/** A category's heading: a bot or group chat dropped on it files there. */
function DropZone({ id, data, className, onContextMenu, children }: { id: string; data: Record<string, unknown>; className: string; onContextMenu?: (e: MouseEvent) => void; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data });
  return (
    <div ref={setNodeRef} className={className} onContextMenu={onContextMenu}>
      {children}
    </div>
  );
}

/** The room being started: a bot dropped on it joins. */
function DropForm({ className, onSubmit, children }: { className: string; onSubmit: (e: FormEvent) => void; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: "draft", data: { zone: "draft" } });
  return (
    <form ref={setNodeRef} className={className} onSubmit={onSubmit}>
      {children}
    </form>
  );
}
