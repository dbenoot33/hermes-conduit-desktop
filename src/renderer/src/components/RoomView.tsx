import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Bot } from "../state/bots";
import {
  addressing,
  canContinue,
  choosingWhoAnswers,
  dayLabel,
  latestDiscussionSettled,
  leadMemberId,
  memberStatusLabel,
  memberStatuses,
  pickableMembers,
  roomMentionChoices,
  roomItems,
  routingChoices,
  startsNewDay,
  type Room,
  type RoomApproval,
} from "../state/groups";
import { RoomSettings } from "./RoomSettings";
import { RoomPeopleSheet } from "./RoomPeopleSheet";
import { withPeople } from "../state/roomChoices";
import { Fragment } from "react";
import { useRoom, type RoomApprovalAnswer } from "../state/useGroups";
import { useRoomCopy } from "../state/useRoomCopies";
import { approvalLine, copyHost, copyLine, copyReadOnly, isOver, leaveMessage, outLine, postRow, takesPosts, type CopyApproval, type RoomCopy } from "../state/roomCopies";
import { BotAvatar, LookFace, RoomFaces } from "./BotsHome";
import { FacePet } from "./FacePet";
import { memberLook, personLook, type RoomLooks } from "../state/roomLooks";
import { askLine, roomChatAgents, wrapUpLine, type RoomChatAgent } from "../state/roomChats";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { MessageActions, QuotedCard, Reply, clock, quoteRequest, revealMessage } from "./Transcript";
import { blockquote, copyableReply, parseRoomReply, roomReplyText, sameQuotedText, type QuoteRequest } from "../state/quote";
import { Icon } from "./icons";
import { PictureGallery, PictureImage, PictureMosaic, PictureProfile, gatewaySource, pictureFrom, usePicture, type PictureSource } from "./Picture";
import { markdownPictures, replyPictures } from "../state/chatPictures";
import { displayName, roomUploadProblem } from "../state/attachments";
import { keptPictures, keptStoredPicture, readRoomPicture, readStoredPicture, roomFileReader } from "../state/roomPictures";
import { isStoredRoomFile, linkedRoomFilesProblem, type RoomFileBytes } from "../state/roomFiles";
import { BytesViewer } from "./FileViewer";
import { t } from "@shared/i18n";
import { JumpToLatest } from "./JumpToLatest"
import { atEnd, keepEndInView } from "../state/scrollEnd";
import { EndFollower } from "../state/sendMotion";
import { useScrollReach } from "../state/scrollReach";
import { keepPlaceOnScale } from "../state/chatScale";
import { Spinner } from "./Spinner";

interface Props {
  room: Room;
  /** The plugin stores room files (`room-files`): a room with other people's agents takes them that way. */
  storesFiles?: boolean;
  /** The plugin reads back the pictures it stored (and, in a copy, your host's copies of them). */
  readsStoredFiles?: boolean;
  /** The plugin reads back a stored room file of any type (`room-file-reads`), so a sent file's chip opens it. */
  opensStoredFiles?: boolean;
  /** Group Info's people in a room with other people's agents: your agents' choices (room-rules), Use my data's free/busy, and Take Out (room-leave). */
  people?: { canSetChoices: boolean; freeBusy: boolean; canLeave: boolean; onChanged: () => void | Promise<void> };
  bots: Bot[];
  /** Every name this Hermes' roster holds, hidden bots included (Add Bot's previous-name check). */
  rosterNames?: readonly string[];
  connected: boolean;
  canStop: boolean;
  /** The room's Hermes keeps files as its messages' own attachments. */
  canAttach: boolean;
  /** The host takes `groups.context`: Group Settings. */
  canEditSettings?: boolean;
  /** Group Settings was asked for from the list: opened as soon as the room can show them, then `onSettingsRequestHandled`. */
  openSettingsRequest?: boolean;
  onSettingsRequestHandled?: () => void;
  /** The host takes `groups.continue`. */
  canContinueDiscussions?: boolean;
  /** The host takes `groups.approve`: Run or Reject on a member's held tool call. */
  canApprove?: boolean;
  /** A room someone else hosts, read from this Hermes' copy of it: no composer, its people's messages under their names. */
  copy?: RoomCopy;
  /** Reads the copies again, for the copy's status. */
  onRefreshCopies?: () => Promise<void>;
  /** Deletes the copy once it's over, when the plugin can. */
  onDeleteCopy?: () => Promise<void>;
  /** This Hermes' plugin posts in rooms other people host. */
  canPostInCopy?: boolean;
  /** Your agents' approvals in the copy, each answered on its card. */
  copyApprovals?: CopyApproval[];
  copyAnswers?: Record<string, RoomApprovalAnswer>;
  onAnswerCopyApproval?: (approval: CopyApproval, choice: "once" | "deny") => void;
  /** Takes all your agents out of the copy, when the plugin can and they're still in. */
  onLeaveCopy?: () => Promise<"left" | "sending">;
  /** How the room's other people and their agents look, as their own Conduits gave it. */
  looks?: RoomLooks;
  /** Opens a private chat about the room with one of your agents (plugin room-chats), asking for notes with `wrapUp`. */
  onOpenRoomChat?: (agent: RoomChatAgent, wrapUp: boolean) => Promise<void>;
  /** The newest event of the hosted room's log on screen, as it comes: its unread dot in the bots list goes (state/botsUnread, hermes-conduit issue 4349). */
  onSeen?: (seq: number) => void;
}

const noRefresh = async () => undefined;

/** A member's tool call the room holds for the user, above the composer: who asks, why, the command, Run and Reject. */
function RoomApprovalCard({
  approval,
  name,
  answer,
  canAnswer,
  onAnswer,
}: {
  approval: RoomApproval;
  name: string;
  answer?: RoomApprovalAnswer;
  canAnswer: boolean;
  onAnswer: (choice: "once" | "deny") => void;
}) {
  const sending = answer?.state === "sending" || answer?.state === "sent";
  const failure = answer?.state === "failed" ? answer.message : null;
  // A reason or a command taller than its box scrolls; a keyboard reaches it only while it does (issue 1746).
  const reason = useScrollReach<HTMLParagraphElement>(t("Approval details"), approval.description);
  const command = useScrollReach<HTMLPreElement>(t("Command"), approval.command);
  return (
    <section className="ask room-approval" aria-label={t("Approval needed")}>
      <header className="ask-head">
        <span className="ask-icon">
          <Icon name="code" />
        </span>
        <span className="ask-title">
          {t("Needs your OK")}
          <span className="ask-chat"> · {name}</span>
        </span>
        {sending ? <Spinner /> : null}
      </header>
      {approval.description ? (
        <p className="ask-text ask-reason" ref={reason.ref} {...reason.reach}>
          {approval.description}
        </p>
      ) : null}
      {approval.command ? (
        <pre className="ask-command" ref={command.ref} {...command.reach}>
          {approval.command}
        </pre>
      ) : null}
      <div className="ask-actions">
        <button
          className="ask-btn primary"
          disabled={!canAnswer || sending || !approval.choices.includes("once")}
          onClick={() => onAnswer("once")}
        >
          {t("Run")}
        </button>
        <button
          className="ask-btn danger"
          disabled={!canAnswer || sending || !approval.choices.includes("deny")}
          onClick={() => onAnswer("deny")}
        >
          {t("Reject")}
        </button>
      </div>
      {failure ? <p className="ask-error">{failure}</p> : null}
    </section>
  );
}

interface ShownFile {
  kind: string;
  name: string;
  /** Where Hermes keeps it, to read a picture back. */
  attachmentId?: string;
  /** A picture's bytes already here (the sender's own, while it sends). */
  dataUrl?: string;
  /** Where the plugin stored it, for one an `@file:` line names. */
  path?: string;
  /** A file's bytes already here (the sender's own, while it sends), so its chip opens it. */
  staged?: RoomFileBytes;
}

/**
 * A room message's file, by its name (a long paste as "Pasted text"). A click
 * opens it in the viewer, as the phone's chip opens it in Quick Look: from the
 * bytes still here while it sends, otherwise read back from Hermes or the
 * plugin's store. One with nothing to read stays a name.
 */
function RoomFileChip({ file, roomId, eventId, opensStored }: { file: ShownFile; roomId: string; eventId?: string; opensStored?: boolean }) {
  const [viewing, setViewing] = useState(false);
  const closeViewer = useCallback(() => setViewing(false), []);
  const name = displayName(file.name);
  const staged = file.staged;
  const read = staged ? () => Promise.resolve(staged) : roomFileReader(file, roomId, eventId, opensStored);
  if (!read) {
    return (
      <span className="chip" title={file.path ?? file.name}>
        <Icon name="file" />
        <span>{name}</span>
      </span>
    );
  }
  return (
    <>
      <button className="chip" title={t("Open {name}", { name })} onClick={() => setViewing(true)}>
        <Icon name="file" />
        <span>{name}</span>
      </button>
      {/* BytesViewer portals itself (OverWindow). */}
      {viewing ? <BytesViewer read={read} name={name} onClose={closeViewer} /> : null}
    </>
  );
}

/**
 * A picture in a room message, read back from Hermes, or from the plugin
 * for one it stored (`readsStored`).
 */
function roomPictureSource(roomId: string, eventId: string | undefined, file: ShownFile, readsStored?: boolean): PictureSource {
  const stored = file.path && readsStored && isStoredRoomFile(file.path) ? file.path : null;
  const key = file.dataUrl ? `data\0${file.name}\0${file.dataUrl.length}` : stored ? `stored\0${stored}` : `room\0${roomId}\0${eventId ?? ""}\0${file.attachmentId ?? file.name}`;
  return {
    key,
    name: file.name,
    kept: () => file.dataUrl ?? (stored ? keptStoredPicture(stored) : file.attachmentId ? keptPictures.get(file.attachmentId) : null),
    read:
      stored ? () => readStoredPicture(stored) : file.attachmentId && eventId ? () => readRoomPicture(roomId, eventId, file.attachmentId!) : undefined,
  };
}

/** A picture in a room message; its name if it won't load. */
function RoomPicture({ roomId, eventId, file, readsStored }: { roomId: string; eventId?: string; file: ShownFile; readsStored?: boolean }) {
  const source = roomPictureSource(roomId, eventId, file, readsStored);
  const src = usePicture(source);
  if (!src) {
    return (
      <span className="chip" title={file.path ?? file.name}>
        <Icon name="image" />
        <span>{displayName(file.name)}</span>
      </span>
    );
  }
  return <PictureImage src={src} name={file.name} className="room-picture" source={source} />;
}

/** A room message's files: pictures as themselves (two or more as one mosaic, desktop#1161), the rest by name. */
function FileChips({ files, roomId, eventId, readsStored, opensStored }: { files: ShownFile[]; roomId: string; eventId?: string; readsStored?: boolean; opensStored?: boolean }) {
  const pictures = files.filter((f) => f.kind === "image");
  const rest = files.filter((f) => f.kind !== "image");
  const mosaic = pictures.length > 1;
  return (
    <div className="attachments">
      {mosaic ? (
        <PictureMosaic className="room-mosaic" pictures={pictures.map((f) => roomPictureSource(roomId, eventId, f, readsStored))} />
      ) : (
        pictures.map((f, i) => <RoomPicture key={i} roomId={roomId} eventId={eventId} file={f} readsStored={readsStored} />)
      )}
      {mosaic && rest.length ? <span className="attachments-break" /> : null}
      {rest.map((f, i) => (
        <RoomFileChip key={i} file={f} roomId={roomId} eventId={eventId} opensStored={opensStored} />
      ))}
    </div>
  );
}

/** A group chat: the user's messages and each bot's under its face and name, read from the room's log. */
export function RoomView({ room: givenRoom, storesFiles = false, readsStoredFiles = false, opensStoredFiles = false, people, bots, rosterNames, connected, canStop, canAttach, canEditSettings, openSettingsRequest, onSettingsRequestHandled, canContinueDiscussions, canApprove, copy, onRefreshCopies, onDeleteCopy, canPostInCopy = false, copyApprovals = [], copyAnswers = {}, onAnswerCopyApproval, onLeaveCopy, looks, onOpenRoomChat, onSeen }: Props) {
  // A copy reads its log from this Hermes' plugin; a room this Hermes hosts, from the gateway.
  const hosted = useRoom(copy ? null : givenRoom, connected, storesFiles, !copy && !!people);
  // Who's who in a room this Hermes hosts with linked people: owners, and who left or was taken out.
  const { whosWho, refreshPeople } = hosted;
  const room = useMemo(
    () => (whosWho && whosWho.roomId === givenRoom.roomId && !copy ? { ...givenRoom, members: withPeople(givenRoom.members, whosWho.people) } : givenRoom),
    [givenRoom, whosWho, copy],
  );
  // What the log shows is read, its newest event first among them.
  const newestSeq = hosted.events.length ? hosted.events[hosted.events.length - 1].seq : 0;
  useEffect(() => {
    if (newestSeq > 0) onSeen?.(newestSeq);
  }, [newestSeq, onSeen]);
  const copied = useRoomCopy(copy ?? null, connected, onRefreshCopies ?? noRefresh);
  const { pending, send, stop, saveContext, changeMembers, continueDiscussion, approvals, answers, approve } = hosted;
  const { events, status, loading, error } = copy ? copied : hosted;
  const host = copy ? copy.from.trim() || t("The host") : "";
  const copyYou = copied.you;
  const items = useMemo(() => roomItems(room, events, copy ? { host, you: copyYou } : undefined), [room, events, copy, host, copyYou]);
  const copyTakesPosts = !!copy && takesPosts(copy, canPostInCopy);
  const [deleting, setDeleting] = useState<"asking" | "deleting" | null>(null);
  const [leaving, setLeaving] = useState<"asking" | "leaving" | null>(null);
  const [leaveNote, setLeaveNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const botFor = (profile?: string) => bots.find((b) => b.name === profile);
  const memberBot = (memberId: string) => {
    const member = room.members.find((m) => m.memberId === memberId);
    // Another Hermes' agent is never one of yours, whatever its id.
    return member?.peer ? undefined : botFor(member?.profile ?? memberId);
  };
  // Your agents in a room with other people's, for a private chat about it.
  const chatAgents = onOpenRoomChat && connected ? roomChatAgents(room.members, (profile) => botFor(profile)?.title) : [];
  const [asking, setAsking] = useState(false);
  const [chatOpening, setChatOpening] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const openChat = async (agent: RoomChatAgent, wrapUp: boolean) => {
    if (!onOpenRoomChat || chatOpening) return;
    setChatOpening(`${agent.profile}|${wrapUp}`);
    setChatError(null);
    try {
      await onOpenRoomChat(agent, wrapUp);
      setAsking(false);
    } catch (e) {
      setChatError(t("Could not open the room's chat: {reason}", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setChatOpening(null);
    }
  };
  useEffect(() => {
    if (!asking) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !chatOpening) {
        event.preventDefault();
        event.stopPropagation();
        setAsking(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [asking, chatOpening]);
  /** Another person's agent's look. */
  const peerLook = (memberId: string) => memberLook(looks, room.members.find((m) => m.memberId === memberId));
  /** A person's look by name; in a room someone else hosts, the host's by the host's name. */
  const lookOf = (name?: string) => personLook(looks, name, copy ? copy.from : undefined);
  // Each member's newest reply: only its pet moves while the member answers, so a long room isn't all moving pets.
  const lastByMember = useMemo(() => {
    const last = new Map<string, number>();
    items.forEach((item, index) => {
      if (item.kind === "member") last.set(item.memberId, index);
    });
    return last;
  }, [items]);
  const busyNames = status.busy.map(
    (id) => room.members.find((m) => m.memberId === id)?.displayName ?? id,
  );

  const scroller = useRef<HTMLDivElement>(null);
  // A text size change keeps the reader on the message they were reading (chatScale.ts).
  useEffect(() => (scroller.current ? keepPlaceOnScale(scroller.current) : undefined), []);
  const pane = useRef<HTMLElement>(null);
  const pinned = useRef(true);
  /** The messages already gone to once: one tried again, or left last as a later one lands, isn't a new send. */
  const sentBefore = useRef<string[]>([]);
  // A reader at the end stays on the newest messages when the scroller shrinks under them (desktop#1341).
  useEffect(() => (scroller.current ? keepEndInView(scroller.current, () => pinned.current) : undefined), []);
  // Keeps the room at its end, eased for a message sent from here (sendMotion.ts).
  const follower = useRef<EndFollower | null>(null);
  useLayoutEffect(() => {
    if (!scroller.current) return;
    const end = new EndFollower(scroller.current, () => pinned.current);
    follower.current = end;
    return () => {
      end.destroy();
      follower.current = null;
    };
  }, []);
  // A message sent from here takes the reader to it, wherever in the room they were, as in a chat and on the phone. Only
  // as it joins the room on screen: a room opened with one still on its way isn't a send.
  const sending = (copy ? copied.outbox : pending).at(-1)?.eventId;
  const lastSending = useRef({ room: room.roomId, id: sending });
  /** A sent message's name in the room's log, once it's there: a room of yours says as it takes it, a copy by its place. */
  const landedAs = (id: string) => {
    if (!copy) return hosted.landedAs(id);
    const post = copied.posts[id]?.status;
    return post?.kind === "posted" ? copied.events.find((e) => e.seq === post.seq)?.eventId : undefined;
  };
  const landedNow = useRef(landedAs);
  landedNow.current = landedAs;
  /** The message last sent from here, whose arrival and first signs of an answer the room eases to. */
  const sentHere = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const was = lastSending.current;
    lastSending.current = { room: room.roomId, id: sending };
    if (was.room !== room.roomId) sentHere.current = undefined;
    const el = scroller.current;
    const sent = !!sending && was.room === room.roomId && was.id !== sending && !sentBefore.current.includes(sending);
    if (sending && !sentBefore.current.includes(sending)) sentBefore.current = [...sentBefore.current.slice(-19), sending];
    if (el && sent) {
      pinned.current = true;
      sentHere.current = sending;
      // Its row while it sends, then the log's, which takes over where that one was.
      follower.current?.sent(() => {
        const landed = landedNow.current(sending);
        return (
          el.querySelector<HTMLElement>(`[data-sent="${CSS.escape(sending)}"] .bubble`) ??
          (landed ? el.querySelector<HTMLElement>(`.user[data-key="${CSS.escape(landed)}"] .bubble`) : null)
        );
      });
    }
    const mine = sentHere.current;
    const newest = sending ?? items.at(-1)?.key;
    const eases = mine !== undefined && (newest === mine || (newest !== undefined && newest === landedNow.current(mine)));
    if (pinned.current) follower.current?.follow(eases);
  }, [room.roomId, items, pending, copied.outbox, status.working]);

  // A message replying to another: the "Replying to" card, then its own words.
  const [quote, setQuote] = useState<QuoteRequest | null>(null);
  const replies = useMemo(() => {
    const map = new Map<string, { author: string; quote: string; message: string }>();
    for (const item of items) {
      if (item.kind !== "user" && item.kind !== "person") continue;
      const reply = parseRoomReply(item.text);
      if (reply) map.set(item.key, reply);
    }
    return map;
  }, [items]);
  const ownWords = (item: { key: string; text: string }) => replies.get(item.key)?.message ?? item.text;
  const jump = (quoted: string) => {
    const target = items.find((i) => i.kind === "member" && sameQuotedText(i.text, quoted));
    return target ? () => revealMessage(scroller.current, target.key) : undefined;
  };

  const names = room.members.map(
    (m) => m.displayName ?? m.profile ?? m.memberId,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [continuing, setContinuing] = useState<string | null>(null);
  const [continueError, setContinueError] = useState<string | null>(null);
  const choosing = useMemo(() => choosingWhoAnswers(room, events, status.context), [room, events, status.context]);
  const showsSettings = !!canEditSettings && !!status.context && !status.disbanded;
  useEffect(() => {
    if (!openSettingsRequest || !showsSettings) return;
    setSettingsOpen(true);
    onSettingsRequestHandled?.();
  }, [openSettingsRequest, showsSettings, onSettingsRequestHandled]);
  // How each bot did with the latest message, in pills under the title, as the phone and Hermes Desktop show it.
  const statuses = useMemo(() => memberStatuses(room, events, status), [room, events, status]);
  const lead = leadMemberId(room, status.context);
  const settled = useMemo(() => !status.working && latestDiscussionSettled(events, pending.length > 0), [events, pending.length, status.working]);
  // The composer's To row, as the phone's: the next message goes to the bots picked here, or to every bot.
  const pickable = useMemo(() => pickableMembers(room.members), [room.members]);
  // Typing `@` lists them too, then everyone, as the phone's room composer does (issue 3657).
  const mentions = useMemo(() => roomMentionChoices(room.members), [room.members]);
  const [recipients, setRecipients] = useState<string[]>([]);
  // A picked bot that leaves drops off, so the row shows who the next message goes to.
  const picked = recipients.filter((h) => pickable.some((m) => m.handle!.trim().toLowerCase() === h.toLowerCase()));
  const handleOf = (memberId: string) => pickable.find((m) => m.memberId === memberId)?.handle?.trim();
  const isPicked = (handle: string) => picked.some((h) => h.toLowerCase() === handle.toLowerCase());
  const toggle = (handle: string) =>
    setRecipients((list) => (list.some((h) => h.toLowerCase() === handle.toLowerCase()) ? list.filter((h) => h.toLowerCase() !== handle.toLowerCase()) : [...list, handle]));
  /** A pill or a bot's picture picks it in the To row, as on the phone, and the message box takes focus. */
  const pickMember = (memberId: string) => {
    const handle = handleOf(memberId);
    if (!handle) return;
    setRecipients((list) => (list.some((h) => h.toLowerCase() === handle.toLowerCase()) ? list : [...list, handle]));
    pane.current?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  };
  const canPick = connected && !status.disbanded && !copy;
  // A copy's pictures are the host's: not readable from this Hermes' gateway, so they show by name.
  const shownFiles = (files: ShownFile[]) => (copy ? files.map((f) => ({ ...f, attachmentId: undefined })) : files);
  // Every picture in the room, oldest first, read when one is clicked: the viewer pages them all (desktop#1161).
  const galleryRead = useRef<() => PictureSource[]>(() => []);
  galleryRead.current = () => {
    const pictures: PictureSource[] = [];
    const here = (list: ReturnType<typeof replyPictures>, profile?: string) =>
      list.map((p) => (p.kind === "here" ? pictureFrom(p.src, p.name) : gatewaySource(p.path, p.name, profile)));
    for (const item of items) {
      if (item.kind === "user" || item.kind === "person") {
        for (const f of item.files ? shownFiles(item.files) : []) {
          if (f.kind === "image") pictures.push(roomPictureSource(room.roomId, item.key, f, readsStoredFiles));
        }
        pictures.push(...here(markdownPictures(ownWords(item))));
      } else if (item.kind === "member") {
        pictures.push(...here(replyPictures(item.text), room.members.find((m) => m.memberId === item.memberId)?.profile));
      }
    }
    return pictures;
  };
  const [roomGallery] = useState(() => () => galleryRead.current());
  return (
    <PictureGallery.Provider value={roomGallery}>
    <main aria-label={room.name} className="chat room" ref={pane}>
      <div className="chat-head">
        <div className="chat-title room-title" title={names.join(", ")}>
          <RoomFaces room={room} bots={bots} size={20} looks={looks} />
          <span className="room-title-name">{room.name}</span>
          <span className="room-title-count">
            {copy
              ? copyApprovals.length
                ? t("Approval needed")
                : copyLine(copy)
              : approvals.length
              ? t("Approval needed")
              : choosing
              ? choosing.lead
                ? t("{name} is choosing who answers…", { name: choosing.lead })
                : t("Choosing who answers…")
              : settled
                ? t("Settled, nobody had more to say")
                : `${names.length} bots`}
          </span>
        </div>
        {chatAgents.length ? (
          <button
            className="chat-head-button"
            title={t("Ask Your Agent")}
            aria-label={t("Ask Your Agent")}
            onClick={() => {
              setChatError(null);
              setAsking(true);
            }}
          >
            <Icon name="chats" />
          </button>
        ) : null}
        {copy && onLeaveCopy ? (
          <button
            className="chat-head-button"
            title={t("Leave Room")}
            aria-label={t("Leave Room")}
            disabled={leaving === "leaving"}
            onClick={() => {
              setLeaveNote(null);
              setLeaving("asking");
            }}
          >
            <Icon name="leave" />
          </button>
        ) : null}
        {copy && onDeleteCopy && isOver(copy) ? (
          <button
            className="chat-head-button"
            title={t("Delete")}
            aria-label={t("Delete")}
            disabled={deleting === "deleting"}
            onClick={() => {
              setDeleteError(null);
              setDeleting("asking");
            }}
          >
            <Icon name="trash" />
          </button>
        ) : null}
        {people && room.linked && (people.canSetChoices || people.canLeave) ? (
          <button
            className="chat-head-button"
            title={t("Members")}
            aria-label={t("Members")}
            onClick={() => setPeopleOpen(true)}
          >
            <Icon name="linked" />
          </button>
        ) : null}
        {showsSettings ? (
          <button
            className="chat-head-button"
            title={t("Group Settings")}
            aria-label={t("Group Settings")}
            onClick={() => setSettingsOpen(true)}
          >
            <Icon name="settings" />
          </button>
        ) : null}
      </div>
      {room.members.length ? (
        <div className="room-pills" role="group" aria-label={t("Members")}>
          {room.members.map((member) => {
            const bot = memberBot(member.memberId);
            const shown = statuses.get(member.memberId);
            const name = member.displayName ?? bot?.title ?? member.profile ?? member.memberId;
            const pick = canPick && handleOf(member.memberId) ? () => pickMember(member.memberId) : undefined;
            return (
              <span
                key={member.memberId}
                className={`room-pill${shown ? ` ${shown}` : ""}${pick ? " pickable" : ""}`}
                role={pick ? "button" : undefined}
                tabIndex={pick ? 0 : undefined}
                title={pick ? t("Mention {name}", { name }) : undefined}
                onClick={pick}
                onKeyDown={pick ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick()) : undefined}
              >
                {bot ? <BotAvatar bot={bot} size={16} /> : peerLook(member.memberId) ? <LookFace look={peerLook(member.memberId)} name={name} size={16} /> : null}
                <span className="room-pill-name">{name}</span>
                {member.owner ? (
                  <span className="room-pill-owner">
                    {lookOf(member.owner) ? <LookFace look={lookOf(member.owner)} name={member.owner} size={12} person /> : null}
                    {member.owner}
                  </span>
                ) : null}
                {member.out ? <span className="room-pill-status">· {outLine(member.out)}</span> : null}
                {member.memberId === lead ? (
                  <span className="room-pill-crown" title={t("Lead")} aria-label={t("Lead")}>
                    ♛
                  </span>
                ) : null}
                {shown ? <span className="room-pill-status">{memberStatusLabel(shown)}</span> : null}
              </span>
            );
          })}
        </div>
      ) : null}
      {asking ? (
        <div className="shortcuts-backdrop" onClick={() => !chatOpening && setAsking(false)}>
          <div className="shortcuts-sheet link-sheet room-chat-sheet" role="dialog" aria-modal="true" aria-label={t("Ask Your Agent")} onClick={(e) => e.stopPropagation()}>
            <header>
              <span />
              <h2>{t("Ask Your Agent")}</h2>
              <button type="button" className="link" onClick={() => setAsking(false)} disabled={!!chatOpening}>
                {t("Done")}
              </button>
            </header>
            {chatError ? <p className="error-text">{chatError}</p> : null}
            {chatAgents.map((agent) => (
              <div key={agent.profile} className="room-chat-agent">
                <button className="secondary" disabled={!!chatOpening} onClick={() => void openChat(agent, false)}>
                  {chatOpening === `${agent.profile}|false` ? t("Working…") : askLine(agent.name)}
                </button>
                <button className="secondary" disabled={!!chatOpening} onClick={() => void openChat(agent, true)}>
                  {chatOpening === `${agent.profile}|true` ? t("Working…") : wrapUpLine(agent.name)}
                </button>
              </div>
            ))}
            <p className="meta">
              {t("Opens a private chat with your agent about this room. Nothing you write there goes to the room. An agent that only listens leaves you notes there when the room goes quiet.")}
            </p>
          </div>
        </div>
      ) : null}
      {peopleOpen && people ? (
        <RoomPeopleSheet
          room={room}
          copy={copy ?? null}
          nameOf={(member) => member.displayName ?? memberBot(member.memberId)?.title ?? member.profile ?? member.memberId}
          canSetChoices={people.canSetChoices}
          freeBusy={people.freeBusy}
          canLeave={people.canLeave}
          onChanged={() => {
            refreshPeople();
            people.onChanged();
          }}
          onClose={() => setPeopleOpen(false)}
        />
      ) : null}
      {settingsOpen && status.context ? (
        <RoomSettings
          room={room}
          context={status.context}
          modes={routingChoices(status)}
          mainBot={bots.find((bot) => bot.isDefault)?.title ?? "Hermes"}
          onSave={saveContext}
          bots={bots}
          rosterNames={rosterNames}
          onChangeMembers={
            copy
              ? undefined
              : async (members) => {
                  // The room's members come from the list: read it again after the change, with the room's new
                  // revision, and after a refusal too, as one is a room changed elsewhere meanwhile.
                  try {
                    await changeMembers(members, givenRoom.revision);
                  } finally {
                    // Awaited, so Members turns back on with the new roster and revision in hand.
                    await people?.onChanged();
                  }
                }
          }
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
      <div
        className="transcript"
        ref={scroller}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = atEnd(el);
        }}
      >
        <div className="transcript-inner">
          {loading ? <div className="notice">{t('Loading…')}</div> : null}
          {error ? <div className="notice error">{error}</div> : null}
          {copy ? (
            isOver(copy) ? <div className="notice">{`${copyHost(copy)} · ${copyLine(copy)}`}</div> : null
          ) : status.disbanded ? (
            <div className="notice">{t('This group chat was disbanded.')}</div>
          ) : null}
          {!loading && !error && items.length === 0 && pending.length === 0 ? (
            <div className="welcome">
              <h2>{room.name}</h2>
              <span>
                {copy && !copyTakesPosts ? copyReadOnly(copy) : t('Everyone here reads what you send. Mention an agent with @ to ask just them.')}
              </span>
            </div>
          ) : null}
          {items.map((item, i) => {
            const at = item.kind === "note" ? undefined : item.at;
            const before = items
              .slice(0, i)
              .reverse()
              .find((x) => x.kind !== "note" && x.at !== undefined);
            const day =
              startsNewDay(
                before && before.kind !== "note" ? before.at : undefined,
                at,
              ) && at !== undefined ? (
                <div className="day-line">{dayLabel(at)}</div>
              ) : null;
            return (
              <Fragment key={item.key}>
                {day}
                {item.kind === "user" ? (
                  <div key={item.key} className="user" data-key={item.key}>
                    {replies.get(item.key) ? (
                      <QuotedCard
                        name={replies.get(item.key)!.author}
                        quote={replies.get(item.key)!.quote}
                        onJump={jump(replies.get(item.key)!.quote)}
                      />
                    ) : null}
                    {item.files ? <FileChips files={shownFiles(item.files)} roomId={room.roomId} eventId={item.key} readsStored={readsStoredFiles} opensStored={opensStoredFiles} /> : null}
                    {ownWords(item).trim() ? (
                      <div className="bubble md-bubble">
                        <Markdown text={ownWords(item)} />
                      </div>
                    ) : null}
                    <span className="time">{clock(item.at)}</span>
                    {ownWords(item).trim() ? (
                      <MessageActions
                        copy={ownWords(item)}
                        menu={[{ label: t('Quote'), onSelect: () => setQuote(quoteRequest({ text: blockquote(ownWords(item)) })) }]}
                      />
                    ) : null}
                  </div>
                ) : item.kind === "person" ? (
                  <div key={item.key} className="room-member room-person" data-key={item.key}>
                    {lookOf(item.name) ? (
                      <LookFace look={lookOf(item.name)} name={item.name} size={30} person />
                    ) : (
                      <span className="bot-avatar blank room-person-face" style={{ width: 30, height: 30 }} aria-hidden="true">
                        {item.name.trim().charAt(0).toUpperCase()}
                      </span>
                    )}
                    <div className="room-member-body">
                      <div className="room-member-name">
                        {item.name}
                        <span className="time">{clock(item.at)}</span>
                      </div>
                      {item.files ? <FileChips files={shownFiles(item.files)} roomId={room.roomId} eventId={item.key} readsStored={readsStoredFiles} opensStored={opensStoredFiles} /> : null}
                      {ownWords(item).trim() ? (
                        <div className="assistant">
                          <div className="bubble person-bubble md-bubble">
                            <Markdown text={ownWords(item)} />
                          </div>
                          <MessageActions
                            copy={ownWords(item)}
                            menu={[{ label: t('Quote'), onSelect: () => setQuote(quoteRequest({ reply: { author: item.name, text: ownWords(item) } })) }]}
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : item.kind === "member" ? (
                  <div key={item.key} className="room-member" data-key={item.key}>
                    {memberBot(item.memberId) && canPick && handleOf(item.memberId) ? (
                      <button
                        className="room-member-face"
                        title={t("Mention {name}", { name: item.name })}
                        aria-label={t("Mention {name}", { name: item.name })}
                        onClick={() => pickMember(item.memberId)}
                      >
                        <span className="room-face">
                          <BotAvatar bot={memberBot(item.memberId)!} size={30} />
                          <FacePet profile={memberBot(item.memberId)!.name} height={20} activity={{ running: lastByMember.get(item.memberId) === i && status.busy.includes(item.memberId) }} />
                        </span>
                      </button>
                    ) : memberBot(item.memberId) ? (
                      <span className="room-face">
                        <BotAvatar bot={memberBot(item.memberId)!} size={30} />
                        <FacePet profile={memberBot(item.memberId)!.name} height={20} activity={{ running: lastByMember.get(item.memberId) === i && status.busy.includes(item.memberId) }} />
                      </span>
                    ) : peerLook(item.memberId) ? (
                      <LookFace look={peerLook(item.memberId)} name={item.name} size={30} />
                    ) : (
                      <span
                        className="bot-avatar blank"
                        style={{ width: 30, height: 30 }}
                      />
                    )}
                    <div className="room-member-body">
                      <div className="room-member-name">
                        {item.name}
                        <span className="time">{clock(item.at)}</span>
                      </div>
                      <div className="assistant">
                        <PictureProfile.Provider
                          value={room.members.find((m) => m.memberId === item.memberId)?.profile}
                        >
                          <Reply text={item.text} />
                        </PictureProfile.Provider>
                        <MessageActions
                          copy={copyableReply(item.text)}
                          menu={[{ label: t('Quote'), onSelect: () => setQuote(quoteRequest({ reply: { author: item.name, text: item.text, ...(item.threadId ? { threadId: item.threadId } : {}) } })) }]}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    key={item.key}
                    className={`notice${item.tone === "error" ? " error" : ""}`}
                  >
                    {item.text}
                    {item.paused && canContinueDiscussions && connected && canContinue(events, item.paused, status.maxContinues) ? (
                      <span className="notice-action">
                        <button
                          className="ask-btn"
                          disabled={continuing === item.paused}
                          onClick={() => {
                            const id = item.paused!;
                            setContinuing(id);
                            setContinueError(null);
                            void continueDiscussion(id)
                              .catch((e) => setContinueError(e instanceof Error ? e.message : String(e)))
                              .finally(() => setContinuing(null));
                          }}
                        >
                          {t("Continue")}
                        </button>
                        {continueError ? <span className="ask-error">{continueError}</span> : null}
                      </span>
                    ) : null}
                  </div>
                )}
              </Fragment>
            );
          })}
          {pending.map((p) => {
            // Parsed once: the quote above the bubble and the words in it (a reply envelope while it sends).
            const reply = parseRoomReply(p.text);
            const words = reply?.message ?? p.text;
            return (
            <div
              key={p.eventId}
              data-sent={p.eventId}
              className={`user pending${p.failed ? " failed" : ""}`}
            >
              {p.attachments.length ? (
                <FileChips
                  roomId={room.roomId}
                  files={p.attachments.map((a) => ({
                    kind: a.kind,
                    name: a.name,
                    dataUrl: a.kind === "image" ? `data:${a.mime};base64,${a.base64}` : undefined,
                    staged: a.kind === "image" ? undefined : { name: a.name, mime: a.mime, base64: a.base64 },
                  }))}
                />
              ) : null}
              {reply ? <QuotedCard name={reply.author} quote={reply.quote} /> : null}
              {words.trim() ? (
                <div className="bubble md-bubble">
                  <Markdown text={words} />
                </div>
              ) : null}
              {p.failed ? (
                <span className="time">
                  {t('Not sent: {reason}', { reason: p.failed })}{" "}
                  <button
                    className="link"
                    onClick={() => void send(p.text, p.attachments, p.eventId, p.threadId)}
                  >
                    {t('Try again')}
                  </button>
                </span>
              ) : (
                <span className="time">{t('Sending…')}</span>
              )}
              {/* Its actions' room from the start, as in a chat (Transcript.tsx). */}
              {words.trim() ? <div className="message-actions" aria-hidden="true" /> : null}
            </div>
            );
          })}
          {copy
            ? copied.outbox.map((o) => {
                const row = postRow(copied.posts[o.eventId], copied.inFlight.has(o.eventId), copy, canPostInCopy);
                return (
                  <div key={o.eventId} data-sent={o.eventId} className={`user pending${row.state === "sending" ? "" : " failed"}`}>
                    <div className="bubble md-bubble">
                      <Markdown text={o.text} />
                    </div>
                    {row.state === "sending" ? (
                      <span className="time">{t("Sending…")}</span>
                    ) : row.state === "notDelivered" ? (
                      <span className="time">
                        <button className="link" onClick={() => void copied.post(o.text, o.eventId)}>
                          {t("Not delivered — retry")}
                        </button>
                      </span>
                    ) : (
                      <span className="time">
                        {row.why}{" "}
                        {row.state === "refused" && row.retry ? (
                          <button className="link" onClick={() => void copied.post(o.text, o.eventId)}>
                            {t("Retry")}
                          </button>
                        ) : null}{" "}
                        {row.state === "refused" ? (
                          <button
                            className="link"
                            onClick={() => {
                              copied.dismiss(o.eventId);
                              setQuote(quoteRequest({ draft: o.text }));
                            }}
                          >
                            {t("Edit")}
                          </button>
                        ) : (
                          <>
                            <button className="link" onClick={() => void navigator.clipboard.writeText(o.text)}>
                              {t("Copy")}
                            </button>{" "}
                            <button className="link" onClick={() => copied.dismiss(o.eventId)}>
                              {t("Dismiss")}
                            </button>
                          </>
                        )}
                      </span>
                    )}
                    <div className="message-actions" aria-hidden="true" />
                  </div>
                );
              })
            : null}
          {status.working ? (
            <div className="status-line">
              <span className="running" />
              {busyNames.length
                ? busyNames.length === 1
                  ? t('{name} is answering…', { name: busyNames[0]! })
                  : t('{names} are answering…', { names: busyNames.join(', ') })
                : t('Working…')}
            </div>
          ) : null}
        </div>
        <JumpToLatest scroller={scroller} onJump={() => (pinned.current = true)} />
      </div>
      <div className="room-confirms">
          {deleting === "asking" || deleting === "deleting" ? (
            <div className="notice room-confirm">
              <strong>{t("Delete this room?")}</strong>{" "}
              {t("Your copy of it and your agents' chats for it are deleted from your Hermes. The others keep theirs.")}
              <span className="notice-action">
                <button
                  className="ask-btn danger"
                  disabled={deleting === "deleting"}
                  onClick={() => {
                    setDeleting("deleting");
                    void onDeleteCopy?.()
                      .catch((e) => setDeleteError(t("Could not delete this room: {reason}", { reason: e instanceof Error ? e.message : String(e) })))
                      .finally(() => setDeleting(null));
                  }}
                >
                  {t("Delete")}
                </button>
                <button className="ask-btn" disabled={deleting === "deleting"} onClick={() => setDeleting(null)}>
                  {t("Cancel")}
                </button>
              </span>
            </div>
          ) : null}
          {deleteError ? <div className="notice error">{deleteError}</div> : null}
          {copy && (leaving === "asking" || leaving === "leaving") ? (
            <div className="notice room-confirm">
              <strong>{t("Leave this room?")}</strong> {leaveMessage(copy)}
              <span className="notice-action">
                <button
                  className="ask-btn danger"
                  disabled={leaving === "leaving"}
                  onClick={() => {
                    setLeaving("leaving");
                    void onLeaveCopy?.()
                      .then((kind) => setLeaveNote(kind === "sending" ? { text: t("Your Hermes is still sending this. The room shows it once it has.") } : null))
                      .catch((e) =>
                        setLeaveNote({ text: t("Could not leave this room: {reason}", { reason: e instanceof Error ? e.message : String(e) }), error: true }),
                      )
                      .finally(() => setLeaving(null));
                  }}
                >
                  {t("Leave Room")}
                </button>
                <button className="ask-btn" disabled={leaving === "leaving"} onClick={() => setLeaving(null)}>
                  {t("Cancel")}
                </button>
              </span>
            </div>
          ) : null}
          {leaveNote ? <div className={`notice${leaveNote.error ? " error" : ""}`}>{leaveNote.text}</div> : null}
      </div>
      {copy && copyApprovals.length ? (
        <div className="room-approvals">
          {copyApprovals.map((approval) => (
            <RoomApprovalCard
              key={approval.id}
              approval={approval}
              name={room.members.find((m) => !m.peer && m.profile === approval.agentProfile)?.displayName ?? approvalLine(approval)}
              answer={copyAnswers[approval.id]}
              canAnswer={connected && !!onAnswerCopyApproval}
              onAnswer={(choice) => onAnswerCopyApproval?.(approval, choice)}
            />
          ))}
        </div>
      ) : null}
      {!copy && approvals.length ? (
        <div className="room-approvals">
          {approvals.map((approval) => (
            <RoomApprovalCard
              key={approval.id}
              approval={approval}
              name={room.members.find((m) => m.memberId === approval.memberId || m.profile === approval.memberId)?.displayName ?? memberBot(approval.memberId)?.title ?? (approval.memberId || t("A member"))}
              answer={answers[approval.id]}
              canAnswer={!!canApprove && connected && !status.disbanded}
              onAnswer={(choice) => void approve(approval, choice)}
            />
          ))}
        </div>
      ) : null}
      {canPick && pickable.length ? (
        <div className="room-to" role="group" aria-label={t("To")} title={t("Only the agents you pick answer. With none picked, every agent can answer.")}>
          <span className="room-to-label" aria-hidden="true">
            {t("To")}
          </span>
          {pickable.map((member) => {
            const handle = member.handle!.trim();
            const bot = memberBot(member.memberId);
            const on = isPicked(handle);
            return (
              <button key={member.memberId} className={`room-to-chip${on ? " picked" : ""}`} aria-pressed={on} onClick={() => toggle(handle)}>
                {bot ? <BotAvatar bot={bot} size={18} /> : peerLook(member.memberId) ? <LookFace look={peerLook(member.memberId)} name={member.displayName ?? handle} size={18} /> : null}
                <span>{member.displayName ?? bot?.title ?? member.profile ?? handle}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {copy && !copyTakesPosts ? (
        <div className="room-read-only" role="note">
          <Icon name="eye" />
          <span>{copyReadOnly(copy)}</span>
        </div>
      ) : (
      <Composer
        placeholder={t('Message {name}…', { name: room.name })}
        running={!copy && canStop && status.working}
        disabled={!connected || status.disbanded}
        onSend={(text, attachments, extras) => {
          // In a room someone else hosts, your Hermes posts it there, named for you.
          if (copy) void copied.post(text);
          else void send(text, attachments, undefined, extras?.replyThreadId);
          if (picked.length) setRecipients([]);
        }}
        onStop={() => void stop()}
        focusKey={room.roomId}
        canAttach={!copy && (room.linked ? storesFiles : canAttach)}
        dropZone={pane}
        checkAttachments={room.linked ? linkedRoomFilesProblem : roomUploadProblem}
        quote={quote}
        wrapReply={(reply, draft) => roomReplyText(reply.text, reply.author, draft)}
        address={(draft) => addressing(draft, picked, room.members)}
        mentions={mentions}
        slashNote={t("Rooms don’t run slash commands, so this goes to the agents as written.")}
      />
      )}
    </main>
    </PictureGallery.Provider>
  );
}
