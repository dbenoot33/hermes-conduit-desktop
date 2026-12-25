/**
 * Studio's local server, on 127.0.0.1 only, behind a key written to a file
 * only this user can read (endpoint.json in Conduit's data folder):
 *
 * - POST /mcp: the Studio MCP tools, as JSON-RPC. Agents reach it through
 *   resources/studio-mcp.js, a stdio bridge any MCP client can start with
 *   Conduit's own executable (no Node install). The bridge says who the
 *   agent is in the x-studio-agent header; Studio joins it to the
 *   production its folder is in.
 * - GET /p/<id>/file/<path>: a production's renders, Cuts, frames and shelf
 *   files, for the Studio window's players (with byte ranges, for seeking).
 * - GET /h/<id>/file/<path>: the same for a film that lives on the Hermes
 *   host, fetched from there once and kept (hostFilms.ts).
 * - GET /p/<id>/still/<path>: a still of a shelf clip, for its card.
 *
 * Everything an agent can do goes through the tools: get the person's
 * changes, close them, publish to the shelf and fetch from it, write the
 * scene hook into its project.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline, Readable } from 'node:stream'
import { cleanSteps, describeAnchor, filmChatTitle, roomTalk, type AgentDid, type AgentKind } from '../../shared/studio'
import { KIT_FILE, KIT_SOURCE } from './kit'
import { EditError } from './edits'
import type { Image, Production } from './production'

export interface AgentInfo {
  kind?: AgentKind
  name?: string
  sessionId?: string
  pid?: number
  socket?: string
  token?: string
  version?: string
  cwd?: string
  machine?: string
  /** A production id named in the agent's MCP config. */
  production?: string
  /** A Hermes bot's dashboard and profile: it calls from there through the plugin's conduit_studio tool (hermes.ts). */
  host?: string
  profile?: string
  /** The title of the bot's chat it called from: a film chat Hermes compacted into a new one keeps it. */
  chatTitle?: string
}

export interface StudioHub {
  byId(id: string): Production | undefined
  /** The open production whose folder holds `cwd`, else the one the person used last. */
  forAgent(info: AgentInfo): Production | undefined
  /** Starts a production in the agent's folder, which shows in the person's Studio at once. */
  start(folder: string, title?: string): Production
  /** The production the person named this way, open or known. */
  byTitle(title: string): Production | undefined
  /** Starts a production for an agent with no folder on this computer (a Hermes bot), in Studio's home folder. */
  startRemote(title: string): Production
}

const PROTOCOL = '2025-06-18'
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.json': 'application/json',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo'
}

export const STUDIO_INSTRUCTIONS =
  'CollaborativeIA Studio: the person directing watches your scene live and sends changes on exact frames, often several at once. When told Studio changes are waiting, call studio_notes. Close each with studio_ack; ask or answer on a note with studio_reply. Use studio_kit once to add the scene hook, studio_publish and studio_fetch for the shared shelf.'

/** A time in a scene: the clip's own frames as { value, rate }, or a number of frames at the Cut's rate. */
const TIME = { type: ['number', 'object'], properties: { value: { type: 'number' }, rate: { type: 'number' } } } as const

/** A scene another tool renders: the command, run in the production's folder once the person allows it. */
const RENDER = {
  type: ['object', 'null'],
  description:
    'a command that renders this scene (Remotion, HyperFrames, Blender, FFmpeg, ComfyUI…), run in the production’s folder once the person allows that command line: { cmd, args (with {out}, and any of {fps} {w} {h} {from} {to} {scene}), inputs (files it reads; a change renders it again), ext (mov, webm or mkv when not mp4) }. With {from} or {to} the file covers just the scene’s in to out. null makes it a scene written in code again',
  properties: { cmd: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, inputs: { type: 'array', items: { type: 'string' } }, ext: { type: 'string', enum: ['mp4', 'mov', 'webm', 'mkv'] } }
} as const

/** A number an operation takes: a constant, or keys of { t (seconds), v, ease }. */
const PARAM = {
  type: ['number', 'array'],
  items: { type: 'object', properties: { t: { type: 'number' }, v: { type: 'number' }, ease: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'] } }, required: ['t', 'v'] }
} as const
/** A scene's stack of Studio's own operations; every field any op takes, op saying which apply. */
const OPS = {
  type: ['array', 'null'],
  description:
    "Studio's own operations on the scene, in order, replacing its list (null for none; change one value with set). Every number is a constant or keys [{t, v, ease}], t in seconds into the scene (into the layer, for a layer's placement); ease linear (unless set), easeIn, easeOut, easeInOut or hold. Timing ops pick which source frame each frame shows, in their order: speed {rate} (2 is twice as fast; keys ramp it), reverse, freeze {at: seconds in the clip, for: seconds}, remap {src: keys of seconds in the clip, the last key the scene's end; may go back}. Picture ops then work on the frame in their order: flip {h, v}, crop {left, right, top, bottom: pixels}, transform {x, y (pixels from the centre, right and down), scale (1 as it fits), rotate (degrees, clockwise), anchorX, anchorY (the point it scales and turns about, pixels from the picture's centre), opacity}, shake {amount: pixels, freq: a second, seed}, dip {color: #rrggbb, amount 0 to 1: key it for a flash or a dip to black}, layer {asset or file: a video with alpha or a still; at: seconds into the scene; in: into its own file; for: how long; fit none, contain or cover; blend normal, add, screen or multiply; and a transform's placement}. Pixels are the production's. freeze and a speed under 1 lengthen the scene, so they also hold a clip shorter than its slot: freeze {at: its last moment, for: 0.17} takes a 0.5 s card to 0.67 s. Each op has an id (given, or its name and a number) for set. Colour, keying, text and effects belong to the tools that render scenes",
  items: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['speed', 'reverse', 'freeze', 'remap', 'flip', 'crop', 'transform', 'shake', 'dip', 'layer'] },
      id: { type: 'string' },
      rate: PARAM,
      at: { type: 'number' },
      for: { type: 'number' },
      in: { type: 'number' },
      src: PARAM,
      h: { type: 'boolean' },
      v: { type: 'boolean' },
      left: PARAM,
      right: PARAM,
      top: PARAM,
      bottom: PARAM,
      x: PARAM,
      y: PARAM,
      scale: PARAM,
      rotate: PARAM,
      anchorX: PARAM,
      anchorY: PARAM,
      opacity: PARAM,
      amount: PARAM,
      freq: PARAM,
      seed: { type: 'number' },
      color: { type: 'string' },
      asset: { type: 'string' },
      version: { type: 'number' },
      file: { type: 'string' },
      fit: { type: 'string', enum: ['none', 'contain', 'cover'] },
      blend: { type: 'string', enum: ['normal', 'add', 'screen', 'multiply'] }
    },
    required: ['op']
  }
} as const

export const STUDIO_TOOLS = [
  {
    name: 'studio_join',
    description:
      'Join a CollaborativeIA Studio production (done by the first Studio call; call again after a restart): the one named by production, else the one this folder belongs to, else the one open in Studio. Your later calls stay with it. Returns the brief: what the production is, how the person sees your work, and the rules. When the person asks you to make a video here and no production is open for this folder, call it with start=true to start one; it shows in their Studio at once.',
    inputSchema: { type: 'object', properties: { production: { type: 'string', description: 'the name of the production to join, as Studio shows it' }, start: { type: 'boolean', description: 'start a production in your working folder if there is none' }, title: { type: 'string', description: 'the production’s name, when starting one' } } }
  },
  {
    name: 'studio_notes',
    description:
      "Get the person's open changes for you, oldest first, plus what they pinned (keep: never undo these). Notes that share a batch were decided together: read them all and work out how they affect each other before changing anything. Each has the exact time and frame, the text, the scene ranges or music range it covers (or the sounds under the Cut a range of the sound lane covers: sounds, by id or file), the object pointed at (a CSS selector, with the times the timeline moves it), a pixel region, or what they marked on the frame (marked_px: a point, a circle, a drawn line or a region, in that frame's pixels; on a shelf asset, several numbered marks: marks, each with its n, its frame and at_s on a clip, read with the note's words, which may name them by number), a join between two shots, or the whole film, and the picture of that frame (inline, a region outlined in red, a mark drawn in gold; numbered marks drawn on a picture per frame).",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'studio_ack',
    description:
      'Close a note after handling it, with one line on what you changed. Studio answers with the frames around the change as they look now next to the frame the person saw: check them. done=false says you are still on it, or reopens a note the frames show is not fixed.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, summary: { type: 'string' }, done: { type: 'boolean' } }, required: ['id', 'summary'] }
  },
  {
    name: 'studio_reply',
    description:
      "Say something to the person in Studio, where they work: on a note's thread (id from studio_notes: ask what they meant, say what you're trying, answer what they wrote there) without closing it, or with no id, a thread of your own about the whole film. They read Studio, not your chat, and their answer comes back on the same thread with the note. An agent Studio started (its Room shows your conversation) says whole-film things in plain words in that conversation instead, and gives an id here.",
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'the note it answers; leave out for a new thread on the whole film' }, text: { type: 'string' } }, required: ['text'] }
  },
  {
    name: 'studio_suggest',
    description:
      "Suggest a change to the person in Studio, on the picture: at a moment of the Working Cut (at_s, or at_s to to_s for a stretch), pointing at something on that frame (point or box, fractions of the frame), or about the whole film (no at_s). Give plan when the suggestion is a change to the Cut's plan (the fields plan takes: edit, remove, set, audio, music…): Studio checks it now, and the person can try it in the Working Cut, compare before and after, then keep it or dismiss it. Nothing changes until they do, so suggest instead of changing the plan yourself when the call is theirs (taste, timing, what to cut). Their answer comes back on the suggestion's thread, and notes lists what they kept or dismissed.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'what you suggest and why, in a line or two' },
        at_s: { type: 'number', description: 'seconds of the Working Cut it is about' },
        to_s: { type: 'number', description: 'the end of the stretch it is about, seconds of the Working Cut' },
        point: { type: 'array', items: { type: 'number' }, description: '[x, y] on the frame at at_s, each 0 to 1 from the top left' },
        box: { type: 'array', items: { type: 'number' }, description: '[x, y, w, h] on the frame at at_s, each 0 to 1 from the top left' },
        plan: { type: 'object', description: 'what it changes: the plan fields edit, remove, set, audio, music, musicIn, musicGain, musicFadeIn, musicFadeOut' }
      },
      required: ['text']
    }
  },
  {
    name: 'studio_publish',
    description:
      'Put an asset you made for the production (image, clip, audio) on its shelf as soon as it exists, before asking the person about it: they review it in Studio, large and beside its other versions, and approve it, ask for changes (a note to you, on that version) or turn it down. A new version in the same slot never replaces an approved one. When a generator made it (an image, video or music model), always give prompt and tool: the person sees what it was made from beside it. Give the slot its editorial role when you know it, independent of the file type: reference (a look or basis for shots), source (footage or a still meant as a shot), overlay (a picture layered over shots), audio (music or a sound under the Cut), review (a review-only export) or master (a finished cut; give source_cut, the Working Cut key it was exported from). Approved references, reviews and masters are never treated as footage to insert.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'the file, absolute or relative to your working folder' },
        title: { type: 'string' },
        slot: { type: 'string', description: 'what it is for, e.g. "Closing card background"; versions share a slot' },
        note: { type: 'string' },
        approved_in_chat: { type: 'boolean', description: 'true only when the person told you in your chat that they approve this exact file; Studio shows it as approved in chat until they confirm it there' },
        prompt: { type: 'string', description: 'the prompt a generator made it from, at most 4000 characters, given every time one did; the person sees it beside the version and in the shot list' },
        tool: { type: 'string', description: 'the generator that prompt was for, e.g. Midjourney or Kling' },
        role: { type: 'string', enum: ['reference', 'source', 'overlay', 'audio', 'review', 'master'], description: 'what the slot is for editorially, independent of the file type; shared by every version of the slot' },
        source_cut: { type: 'string', description: 'for a master: the Working Cut key it was exported from, tracked apart from approval' }
      },
      required: ['path', 'title']
    }
  },
  {
    name: 'studio_classify',
    description:
      'Give a shelf slot its editorial role, when its intent was missing or changed: reference (look/basis, never inserted), source (footage or a still meant as a shot), overlay (laid over shots), audio (music or sounds under the Cut), review (review-only export) or master (a finished cut, with source_cut: the Working Cut key it was exported from). Roles are independent of file extensions and shared by every version of the slot. Classifying changes no approval and inserts nothing into the Cut.',
    inputSchema: {
      type: 'object',
      properties: {
        slot: { type: 'string', description: 'the shelf slot to classify' },
        role: { type: 'string', enum: ['reference', 'source', 'overlay', 'audio', 'review', 'master'] },
        source_cut: { type: 'string', description: 'for role master: the Working Cut key it was exported from' },
        version: { type: 'number', description: 'for role master with source_cut: the version it belongs to (default the approved version, else the newest)' }
      },
      required: ['slot', 'role']
    }
  },
  {
    name: 'studio_need',
    description:
      "Ask the person for an asset you can't make yourself (a still, a shot, a sound) that they will make elsewhere: give the slot it fills and the prompt you would give a generator. Studio shows it on the shelf as needed and, with beat, on that shot in the Plan's shot list and under For you to generate, with the prompt to copy; the person may rewrite the prompt before making it. The file they drop on it becomes that slot's version, approved, and you're told at once, with the prompt it was made from when they changed it (and in studio_notes, needs_answered). Asking again for the same slot changes what you give and keeps the rest (kind, shape, seconds, note, beat, tool), and keeps the prompt it replaces.",
    inputSchema: {
      type: 'object',
      properties: {
        slot: { type: 'string', description: 'what it is for, e.g. "Lantern sky"; the plan names it by this slot once it is given' },
        prompt: { type: 'string', description: 'what to make, as you would prompt an image, video or music generator' },
        kind: { type: 'string', enum: ['image', 'video', 'audio'] },
        shape: { type: 'string', description: 'its shape or size, e.g. 16:9 or 1920x1080' },
        seconds: { type: 'number', description: 'for a clip or a sound, how long' },
        note: { type: 'string', description: 'anything else they should know, in a line' },
        beat: { type: 'string', description: "the shot it is for: a beat's id on the Board (left out when asking again, it stays)" },
        tool: { type: 'string', description: 'the generator the prompt is written for, e.g. Midjourney or Kling' }
      },
      required: ['slot', 'prompt']
    }
  },
  { name: 'studio_find', description: "Look for assets on the shelf (anyone's): title, slot, version, whether the person approved it, who made it, and a clip's own frame rate (fps). The person sees a clip's frames in the Shelf counted from 0 at that rate: name frames that way.", inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  {
    name: 'studio_fetch',
    description: 'Copy a shelf asset into your project. Defaults to the approved version, else the newest. Returns the path written.',
    inputSchema: {
      type: 'object',
      properties: {
        slot: { type: 'string', description: 'the slot or title from studio_find' },
        version: { type: 'number' },
        dest: { type: 'string', description: 'where in your project, e.g. public/card.png (default: public/<file> when there is a public folder)' }
      },
      required: ['slot']
    }
  },
  {
    name: 'studio_status',
    description:
      "Tell the person what you are doing now: text, one line. For work with several steps, steps is your plan for it in order, each done, now (the one you're on, with progress 0 to 1 when you know it) or next; send it again as you move, and they watch it live in the Room and on the Stage. Leave steps out to change only the line; an empty list clears them. The person sees the line only while you work; when you go quiet, Studio shows the last thing you did instead, and a call after ten minutes quiet clears the line, so set it again when you start new work.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        steps: {
          type: 'array',
          maxItems: 12,
          items: { type: 'object', properties: { text: { type: 'string' }, state: { type: 'string', enum: ['done', 'now', 'next'] }, progress: { type: 'number', minimum: 0, maximum: 1 } }, required: ['text', 'state'] }
        }
      },
      required: ['text']
    }
  },
  {
    name: 'studio_plan',
    description:
      "Read the Cut's plan, or change it. Scenes play in order, each a scene written in code (just its id), a clip or a still (from the shelf, asset: its slot, optionally version, or a file in this folder; a still shows for out_s seconds), or a scene another tool renders (render: its command, which the person allows once per production; the plan answers how each stands). A scene's in and out are where it starts and stops in its clip: in_s and out_s in seconds, or in and out as the clip's own frames, counted from 0 as the person sees them in the Shelf, { value: 37, rate: 24 } (a plain number is frames at the Cut's rate). xfade_s crossfades it over the scene before. Studio itself flips, crops, moves, retimes, shakes, dips and lays pictures over a scene (ops), so change those numbers here rather than render the shot again; colour, keying, text animation and effects belong to the tools that render scenes. The Cut runs at rate frames a second (30 unless set; set it to the footage's rate, which studio_sources gives, so cuts land on its exact frames). Change one or a few scenes with edit (each scene's id and only what changes; after places it, or a new scene) and take scenes out with remove; scenes replaces the whole plan. music is a shelf audio slot or a file, or null, at musicGain dB with musicFadeIn and musicFadeOut seconds; audio is the sounds under the Cut (effects, a voice), each placed at seconds into the Cut, or into a scene so it moves with it. The plan keeps the exact version it names, so a newer version on the shelf never replaces one silently. Answers with the plan, each time as given and in seconds, and its version: send it back as base_version so a change made against an older plan is refused. link connects Board beats to scenes in one transaction with this change: each { beat, scene, ...the scene's fields } makes or changes that scene (a source range: asset, in_s, out_s, xfade_s...) and sets the beat's scene, validated whole before anything is written. dry_run=true checks the same change and returns the diff (scenes added, removed, reordered or changed; duplicate_ids when the plan lists a scene id more than once; beats linked; settings_changed) without writing the plan or the Board.",
    inputSchema: {
      type: 'object',
      properties: {
        edit: {
          type: 'array',
          description: 'scenes to change or add, by id: only the fields given change (null clears one); after: the scene it follows ("" or null for first); a new scene without after goes at the end',
          items: { type: 'object', properties: { id: { type: 'string' }, after: { type: ['string', 'null'] }, asset: { type: 'string' }, version: { type: 'number' }, file: { type: 'string' }, in_s: { type: ['number', 'null'] }, out_s: { type: ['number', 'null'] }, xfade_s: { type: ['number', 'null'] }, in: TIME, out: TIME, xfadeIn: TIME, render: RENDER, ops: OPS }, required: ['id'] }
        },
        remove: { type: 'array', items: { type: 'string' }, description: 'ids of scenes to take out of the plan' },
        scenes: {
          type: 'array',
          description: 'the whole plan, replacing it',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              asset: { type: 'string', description: 'a shelf clip, by slot' },
              version: { type: 'number' },
              file: { type: 'string', description: 'a clip in this folder' },
              in_s: { type: 'number', description: 'where it starts in its clip, in seconds' },
              out_s: { type: 'number', description: 'where it stops in its clip, in seconds' },
              xfade_s: { type: 'number', description: 'crossfade from the scene before, in seconds' },
              in: { ...TIME, description: 'first frame: the clip’s own, counted from 0, { value, rate }, or a number at the Cut’s rate' },
              out: { ...TIME, description: 'the frame after the last' },
              xfadeIn: { ...TIME, description: 'crossfade from the scene before' },
              render: RENDER,
              ops: OPS
            },
            required: ['id']
          }
        },
        rate: { type: 'number', description: "the Cut's frames a second: 23.976, 24, 25, 29.97, 30, 48, 50, 59.94 or 60" },
        music: { type: ['string', 'null'], description: 'a shelf audio slot or a file in this folder; null for none' },
        musicIn: { type: 'number', description: 'seconds into the song the Cut\'s first frame plays (where the song is cut in)' },
        musicGain: { ...PARAM, type: ['number', 'array', 'null'], description: "the music's level in dB, -60 to 24 (0 as it is), or keys [{t: seconds into the Cut, v: dB}] to duck it under a line" },
        musicFadeIn: { type: ['number', 'null'], description: 'seconds the music fades in over from the first frame' },
        musicFadeOut: { type: ['number', 'null'], description: 'seconds the music fades out over before the last frame' },
        audio: {
          type: ['array', 'null'],
          description: "the sounds under the Cut, replacing the list (null for none; change one value with set): each a shelf asset or a file (audio, or a video's sound), at seconds into the Cut, or into scene (its id) so it moves with it; in and out seconds in its own file; gain dB, or keys [{t: seconds into the sound, v: dB}]; fadeIn and fadeOut seconds; an id (given, or sound1, sound2…). Mixed as they are, never made quieter to fit",
          items: { type: 'object', properties: { id: { type: 'string' }, asset: { type: 'string' }, version: { type: 'number' }, file: { type: 'string' }, scene: { type: 'string' }, at: { type: 'number' }, in: { type: 'number' }, out: { type: 'number' }, gain: PARAM, fadeIn: { type: 'number' }, fadeOut: { type: 'number' } } }
        },
        set: {
          type: 'array',
          description: 'values changed alone, each { scene, op (the operation\'s id), param, value } or { sound (its id), param, value }; value a number, keys [{t, v, ease}], or null to take it away. E.g. { "scene": "s12", "op": "transform1", "param": "scale", "value": [{"t":0,"v":1},{"t":3,"v":1.1,"ease":"easeInOut"}] }',
          items: { type: 'object', properties: { scene: { type: 'string' }, op: { type: 'string' }, sound: { type: 'string' }, param: { type: 'string' }, value: { type: ['number', 'array', 'string', 'boolean', 'null'] } }, required: ['param'] }
        },
        link: {
          type: 'array',
          description: 'beats linked to scenes in the same transaction: each names a Board beat (beat) and the scene it makes or changes (scene), plus any scene fields (asset, version, file, in_s, out_s, xfade_s, in, out, xfadeIn, ops, render); validated whole with the rest of the change before anything is written',
          items: {
            type: 'object',
            properties: {
              beat: { type: 'string', description: 'the Board beat id' },
              scene: { type: 'string', description: 'the scene id to make or change' },
              asset: { type: 'string' }, version: { type: 'number' }, file: { type: 'string' },
              in_s: { type: ['number', 'null'] }, out_s: { type: ['number', 'null'] }, xfade_s: { type: ['number', 'null'] },
              in: TIME, out: TIME, xfadeIn: TIME, render: RENDER, ops: OPS
            },
            required: ['beat', 'scene']
          }
        },
        dry_run: { type: 'boolean', description: 'true: check the change and return its diff without writing the plan or the Board' },
        base_version: { type: 'string', description: 'the plan version (from the last answer) this change is made against: refused if the plan changed since, so two agents never undo each other' },
        page: { type: ['string', 'null'], description: 'the scene page\'s address (your dev server); null for none' }
      }
    }
  },
  {
    name: 'studio_frames',
    description:
      "Look at a Cut: its frames at given seconds (at_s, up to 12), each from its scene's own clip or page at the production's full size when that is what the Cut shows, or a contact sheet of a stretch (from_s, to_s, count up to 48) from the Cut itself. Each picture says which scene and how far into it. Check a trim, a crossfade or a whole pass without copying the Cut anywhere. With scene, look at that scene's own frames instead, at scene-local seconds (at_s) or 0-based frames (frame, at the Cut's rate; frame needs scene): read-only, it never moves the Stage's playhead. Read the Stage's selected scene with studio_stage_state.",
    inputSchema: {
      type: 'object',
      properties: {
        cut: { type: 'string', description: 'working (default), approved, or a saved pass by its name' },
        scene: { type: 'string', description: 'a scene id from the plan: return that scene\'s own frames at scene-local at_s or frame' },
        at_s: { type: ['number', 'array'], items: { type: 'number' }, description: 'seconds in the Cut, or with scene, seconds into that scene' },
        frame: { type: ['number', 'array'], items: { type: 'number' }, description: 'with scene (required for frame): a 0-based frame in that scene at the Cut\'s rate, or a list (up to 12)' },
        full: { type: 'boolean', description: 'false: the Cut’s own frames at its preview size, as assembled' },
        from_s: { type: 'number' },
        to_s: { type: 'number' },
        count: { type: 'number', description: 'frames on the contact sheet (default 12)' }
      }
    }
  },
  {
    name: 'studio_stage_state',
    description:
      "Read what the Stage has selected, without changing it: the scene id and its version, the Stage URL, the scene page address, the frame size, duration and Cut rate, and every scene in the plan with the one on the Stage marked. The playhead is not persisted: to look at a scene-local moment use studio_frames with scene and at_s or frame; use studio_notes for the person's changes pinned to the live Stage.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'studio_rhythm',
    description:
      "The rhythm of the Cut's music, apart from the Board's story beats: the beats and hits of the Cut's music, in seconds into the Cut (the song's own seconds less musicIn), with its tempo, and each cut between scenes in the Working Cut with the beat nearest it: off_s and off_frames say how far the beat is from the cut, so moving the scene before's out by that much puts the cut on the beat (the cuts after it move with it). hits_s are the song's clear accents (drums, stabs), for a cut that should land on one. steadiness, 0 to 1, says how clearly the song keeps a pulse; under about 0.2 cut on hits. also_bpm, when given, is twice or half bpm, which the song counts nearly as well (a fast song felt in half time): for twice, add the midpoints of beats_s; for half, keep every other beat. source finds them in another song or clip instead, in its own seconds. Studio finds them itself, once per file.",
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'a song or clip as studio_sources names it, or a shelf slot (default: the Cut\'s music)' },
        from_s: { type: 'number', description: 'only from here, seconds' },
        to_s: { type: 'number', description: 'only up to here, seconds' }
      }
    }
  },
  {
    name: 'studio_sources',
    description:
      "The production's footage and audio: every clip and song in the plan, on the shelf and in the folder, how long each is, a video's own frame rate, which stretches the Cut uses (by scene, or the music) and which it leaves out, and whether it has a transcript. Use it to find a better take or an unused moment, and to read what the person means when a change points at a source. query and kind narrow the list. copies marks files that are the same clip as another (an upscale, a second export): the list then shows only the one kept, with its copies, unless the plan uses a copy.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'only sources whose name or file has these words' },
        kind: { type: 'string', enum: ['video', 'audio'] },
        copies: { type: 'array', description: 'file is a copy of of (of null unmarks it)', items: { type: 'object', properties: { file: { type: 'string' }, of: { type: ['string', 'null'] } }, required: ['file', 'of'] } }
      }
    }
  },
  {
    name: 'studio_transcript',
    description:
      "Read a source's transcript, or write it: segments of { start, end (the source's seconds), text, speaker }. Write one for footage with speech (from your own transcription), so the person can read along, see which words the Cut keeps and point at lines.",
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'the source as studio_sources names it (its file, or a shelf slot)' },
        segments: { type: 'array', minItems: 1, items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' }, text: { type: 'string' }, speaker: { type: 'string' } }, required: ['start', 'end', 'text'] } }
      },
      required: ['source']
    }
  },
  {
    name: 'studio_board',
    description:
      "Read the Board, or lay it out: the idea (the film in a sentence or two: what happens, its look, its length; the Board shows it first) and the film's beats in order, which the person sees as the Plan's shot list: each { id, title, what (what happens, or the line said), camera (how it's shot: framing, lens, move), seconds (how long it should run), refs (shelf slots it follows: a reference, a product photo, a style frame), scene (the plan's scene that makes it, once there is one) }, at most 200 beats, each id and scene at most 64 characters, title and camera 120, what 2000, refs 12. Useful, never required: lay it out when the person wants to plan before making, keep each beat's scene in step as you build, and name a beat in studio_need so its prompts show on that shot.",
    inputSchema: {
      type: 'object',
      properties: {
        idea: { type: ['string', 'null'], description: 'the film in a sentence or two, at most 600 characters; null clears it; left out, it stays' },
        beats: {
          type: 'array',
          description: 'the whole Board, in order; it replaces the one there (left out, the beats stay)',
          items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, what: { type: 'string' }, camera: { type: 'string' }, seconds: { type: 'number' }, refs: { type: 'array', items: { type: 'string' } }, scene: { type: 'string' } }, required: ['id', 'title'] }
        }
      }
    }
  },
  {
    name: 'studio_page',
    description:
      "Read or write the film's Plan: pages of Markdown in the production's Plan folder that hold the film written down, so anyone who joins knows what's going on. Start here (what the film is, where it stands, what's next, the rules a newcomer must keep) is handed whole to every agent that joins; others: Script (dialogue, narration, lyrics with their times, on-screen text, each under the shot it belongs to), Characters and look, Decisions (what was chosen, what was turned down and why), and any page you name. Studio keeps a where-it-stands part of Start here up to date itself; don't write it. No page: lists the pages and where the film stands. page alone: reads it (version: an earlier one, 1 the newest). page with text: replaces it whole; with append=true adds text at its end (a decision as it's made). The person reads and edits these pages in Studio, and every version is kept. Keep them true as the film changes, writing a thing down in the turn it's settled with the person, not at the end: they are how the next agent learns the film, and how the person sees you understood.",
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'the page, e.g. "Start here", "Script", "Decisions"' },
        text: { type: 'string', description: 'the page in Markdown, at most 100,000 characters (or, with append, what to add)' },
        append: { type: 'boolean', description: 'add text at the end of the page instead of replacing it' },
        version: { type: 'number', description: 'read an earlier version: 1 is the newest' }
      }
    }
  },
  {
    name: 'studio_kit',
    description: `Write the Studio scene hook (${KIT_FILE}) into your project, so the Stage can play, seek and point at your scene and Studio can render it. Call attachStudio({ dur, seek, tl }) once the timeline exists; seek(t) must draw exactly the frame at t seconds.`,
    inputSchema: { type: 'object', properties: { dest: { type: 'string', description: `default: src/${KIT_FILE}` } } }
  }
] as const

type Out = Record<string, unknown> & { images?: Image[] }

type SchemaLike = { type?: string | readonly string[]; items?: SchemaLike; properties?: Record<string, SchemaLike> }

/**
 * An older copy of a tool (a chat keeps the definitions it started with) sends a field it doesn't know, or knows
 * by an older shape, as text: a list or object written as JSON is taken as that, "null" as null where null is one of
 * its kinds, and anything else is refused saying it came as text, never as a complaint about what's inside. Where
 * text is one of its kinds too, only "null" and a JSON list (where a list is) are taken; other text stays text.
 */
export function argsFromText(schema: SchemaLike, args: Record<string, unknown>): Record<string, unknown> {
  const fix = (s: SchemaLike | undefined, v: unknown, path: string): unknown => {
    if (!s) return v
    const kinds: readonly string[] = Array.isArray(s.type) ? s.type : typeof s.type === 'string' ? [s.type] : []
    const list = kinds.includes('array')
    const obj = kinds.includes('object')
    if (typeof v === 'string' && kinds.includes('string')) {
      // a field that also takes text: "null" for none, and a list written as JSON, are what an older copy meant
      if (v.trim() === 'null' && kinds.includes('null')) return null
      if (list && v.trim().startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(v)
          if (Array.isArray(parsed)) v = parsed
        } catch {
          // text that only looks like a list stays text
        }
      }
    } else if (typeof v === 'string') {
      if (v.trim() === 'null' && kinds.includes('null')) return null
      if (list || obj) {
        const what = list ? 'a list' : 'an object'
        let parsed: unknown
        try {
          parsed = JSON.parse(v)
        } catch {
          throw new EditError(`${path} arrived as text, not ${what}; send ${what} itself`)
        }
        const fits = (list && Array.isArray(parsed)) || (obj && !!parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        if (!fits) throw new EditError(`${path} arrived as text, not ${what}; send ${what} itself`)
        v = parsed
      }
    }
    if (Array.isArray(v) && s.items) return v.map((x, i) => fix(s.items, x, `${path} ${i + 1}`))
    if (v && typeof v === 'object' && !Array.isArray(v) && s.properties) {
      const o = { ...(v as Record<string, unknown>) }
      for (const [k, sub] of Object.entries(s.properties)) if (k in o) o[k] = fix(sub, o[k], path ? `${path} ${k}` : k)
      return o
    }
    return v
  }
  return fix(schema, args, '') as Record<string, unknown>
}

/**
 * studio_plan's fields as Studio takes them now, in words. A chat can keep the tool definitions it started with
 * (claude.ai does: a restart brings new tools, not changed ones), so the join answer carries this, where any
 * client reaches it.
 */
export function planReference(): string {
  type Prop = { type?: unknown; description?: string; items?: { properties?: Record<string, Prop> } }
  const plan = STUDIO_TOOLS.find(t => t.name === 'studio_plan')!.inputSchema.properties as unknown as Record<string, Prop>
  const line = (k: string, v: Prop) => `${k}${v.description ? `: ${v.description}` : ''}`
  // the schema is kept by hand: a missing node leaves its part out rather than fail every join
  const scene = plan.scenes?.items?.properties ?? {}
  const edit = plan.edit?.items?.properties ?? {}
  return [
    'studio_plan as Studio takes it now. Your copy of the tool may be older; these fields work whatever it shows. Send lists as lists and null as null, never as text.',
    'Fields: ' + Object.entries(plan).map(([k, v]) => line(k, v)).join(' | '),
    'A scene (in scenes, or in edit, which also takes after): ' +
      Object.entries({ ...scene, ...edit })
        .filter(([k]) => k !== 'ops')
        .map(([k, v]) => line(k, scene[k] ?? v))
        .join(' | '),
    `ops: ${OPS.description}`
  ].join('\n')
}

export class StudioServer {
  readonly key = randomBytes(24).toString('hex')
  private server: Server | null = null
  port = 0
  private joined = new Map<string, string>()
  /** The production a local agent joined, so its later calls stay there wherever its folder is. */
  private chose = new Map<string, string>()

  /** A file of a film that lives on the Hermes host, fetched to this computer (hostFilms.ts), else null. */
  hostFile: ((id: string, rel: string) => Promise<string | null>) | null = null
  /** A host film's video or sound, streamed from the host as the player asks for it (hostFilms.ts), else null. */
  hostStream: ((id: string, rel: string, range: string, signal: AbortSignal) => Promise<{ file: string } | { response: Response } | null>) | null = null

  constructor(private hub: StudioHub) {}

  /** Listens on a free port; `endpointFiles` get its address and key (only this user can read them). */
  async start(endpointFiles: string[] = []): Promise<number> {
    const server = createServer((req, res) => void this.handle(req, res).catch(e => send(res, 500, { error: String((e as Error).message) })))
    await new Promise<void>((ok, fail) => {
      server.once('error', fail)
      server.listen(0, '127.0.0.1', () => ok())
    })
    this.server = server
    this.port = (server.address() as { port: number }).port
    const said = JSON.stringify({ url: `http://127.0.0.1:${this.port}`, key: this.key, pid: process.pid })
    // the first is Conduit's own copy and must be written; the rest are fallbacks a locked-down home may refuse
    endpointFiles.forEach((file, i) => {
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        writeFileSync(file, said, { mode: 0o600 })
      } catch (e) {
        if (i === 0) {
          server.close()
          this.server = null
          throw e
        }
        console.warn(`CollaborativeIA Studio: couldn't write its address to ${file}:`, (e as Error).message)
      }
    })
    return this.port
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }

  /** The base address of a production's files, key included, for the window's players. */
  filesBase(id: string): string {
    return `http://127.0.0.1:${this.port}/p/${encodeURIComponent(id)}/file?k=${this.key}`
  }

  /** The same for a film that lives on the Hermes host: its files come from there (hostFilms.ts). */
  hostFilesBase(id: string): string {
    return `http://127.0.0.1:${this.port}/h/${encodeURIComponent(id)}/file?k=${this.key}`
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || url.searchParams.get('k') || ''
    const a = Buffer.from(given)
    const b = Buffer.from(this.key)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // a page in a browser on this computer must not reach Studio: no CORS, and no request that names another origin
    if (req.headers.origin && req.headers.origin !== 'null') return send(res, 403, { error: 'no' })
    if (!this.authorized(req, url)) return send(res, 401, { error: 'Studio needs its key' })
    const file = /^\/p\/([^/]+)\/file\/(.+)$/.exec(url.pathname)
    if (req.method === 'GET' && file) return this.serveFile(req, res, decodeURIComponent(file[1]), file[2].split('/').map(decodeURIComponent).join('/'))
    const still = /^\/p\/([^/]+)\/still\/(.+)$/.exec(url.pathname)
    if (req.method === 'GET' && still) {
      const f = await this.hub.byId(decodeURIComponent(still[1]))?.shelfStill(still[2].split('/').map(decodeURIComponent).join('/'))
      if (!f) return send(res, 404, { error: 'no still of that clip' })
      return this.serveAbs(req, res, f)
    }
    const hosted = /^\/h\/([^/]+)\/file\/(.+)$/.exec(url.pathname)
    if (req.method === 'GET' && hosted) {
      const id = decodeURIComponent(hosted[1])
      const rel = hosted[2].split('/').map(decodeURIComponent).join('/')
      // a video or a sound plays as it arrives from the host, never copied down whole first
      const stop = new AbortController()
      res.on('close', () => stop.abort())
      let streamed: { file: string } | { response: Response } | null = null
      try {
        streamed = (await this.hostStream?.(id, rel, String(req.headers.range ?? ''), stop.signal)) ?? null
      } catch (e) {
        const code = (e as { code?: number }).code
        if (code === 404) return send(res, 404, { error: 'no such file' })
        if (code === 416) return send(res, 416, { error: 'range not satisfiable' })
        return send(res, 502, { error: (e as Error).message })
      }
      if (streamed && 'file' in streamed) return this.serveAbs(req, res, streamed.file)
      if (streamed) return relay(res, streamed.response, MIME[extname(rel).toLowerCase()] ?? 'application/octet-stream')
      let f: string | null = null
      try {
        f = (await this.hostFile?.(id, rel)) ?? null
      } catch (e) {
        return send(res, 502, { error: (e as Error).message })
      }
      if (!f) return send(res, 404, { error: 'no such file' })
      return this.serveAbs(req, res, f)
    }
    const source = /^\/p\/([^/]+)\/source$/.exec(url.pathname)
    if (req.method === 'GET' && source) {
      const f = this.hub.byId(decodeURIComponent(source[1]))?.sourceForWindow(url.searchParams.get('f') ?? '')
      if (!f) return send(res, 404, { error: 'no such source' })
      return this.serveAbs(req, res, f)
    }
    const clip = /^\/p\/([^/]+)\/(clip|src)\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'GET' && clip) {
      const p = this.hub.byId(decodeURIComponent(clip[1]))
      const scene = decodeURIComponent(clip[3])
      const f = p?.mediaFile(scene)
      if (!p || !f) return send(res, 404, { error: 'no such clip' })
      if (clip[2] === 'src') return this.serveAbs(req, res, f)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" })
      res.end(clipPage(`/p/${encodeURIComponent(p.id)}/src/${encodeURIComponent(scene)}?k=${this.key}&v=${encodeURIComponent(url.searchParams.get('v') ?? '')}`, p.stageSize()))
      return
    }
    if (req.method === 'POST' && url.pathname === '/mcp') {
      const msg = JSON.parse((await body(req)) || '{}')
      let info: AgentInfo = {}
      try {
        info = JSON.parse(String(req.headers['x-studio-agent'] ?? '{}')) as AgentInfo
      } catch {
        /* an agent that says nothing about itself is a plain MCP client */
      }
      const reply = await this.rpc(msg, info)
      if (reply === null) {
        res.writeHead(202).end()
        return
      }
      return send(res, 200, reply)
    }
    send(res, 404, { error: 'not found' })
  }

  /** The Stage's player page for a clip scene: a production's address with the key. */
  clipPage(id: string, scene: string): string {
    return `http://127.0.0.1:${this.port}/p/${encodeURIComponent(id)}/clip/${encodeURIComponent(scene)}?k=${this.key}`
  }

  private serveFile(req: IncomingMessage, res: ServerResponse, id: string, rel: string): void {
    const f = this.hub.byId(id)?.fileFor(rel)
    if (!f) return send(res, 404, { error: 'no such file' })
    this.serveAbs(req, res, f)
  }

  private serveAbs(req: IncomingMessage, res: ServerResponse, f: string): void {
    const size = statSync(f).size
    const type = MIME[extname(f).toLowerCase()] ?? 'application/octet-stream'
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''))
    if (range && (range[1] || range[2])) {
      const a = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      const b = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1
      if (a > b || a >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` }).end()
        return
      }
      res.writeHead(206, { 'content-type': type, 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${size}`, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' })
      answer(res, f, a, b)
      return
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' })
    answer(res, f)
  }

  /** One JSON-RPC message; null for a notification. */
  async rpc(m: { jsonrpc?: string; id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } }, info: AgentInfo): Promise<object | null> {
    const ok = (result: object) => ({ jsonrpc: '2.0', id: m.id, result })
    if (m.id === undefined) return null
    switch (m.method) {
      case 'initialize':
        return ok({ protocolVersion: m.params?.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'conduit-studio', version: '1' }, instructions: STUDIO_INSTRUCTIONS })
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: STUDIO_TOOLS })
      case 'tools/call': {
        const name = m.params?.name ?? ''
        try {
          const out = await this.call(name, m.params?.arguments ?? {}, info)
          const images = out.images ?? []
          const { images: _i, ...rest } = out
          return ok({
            content: [{ type: 'text', text: JSON.stringify(rest, null, 1) }, ...images.flatMap(i => [{ type: 'text', text: i.caption }, { type: 'image', data: i.b64, mimeType: i.mime }])]
          })
        } catch (e) {
          return ok({ isError: true, content: [{ type: 'text', text: String((e as Error).message) }] })
        }
      }
      default:
        return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } }
    }
  }

  private agentKey(p: Production, info: AgentInfo): string {
    // a bot is one agent whichever of its chats calls (its session changes with each chat and after a compression)
    if (info.kind === 'hermes') return `${p.id}:hermes:${info.host ?? ''}:${info.profile ?? ''}`
    return `${p.id}:${info.sessionId ?? `${info.pid ?? ''}:${info.cwd ?? ''}:${info.name ?? ''}`}`
  }

  /** Joins the agent on its first call, and after Conduit restarted. */
  private ensure(p: Production, info: AgentInfo, force = false): string {
    const k = this.agentKey(p, info)
    let id = this.joined.get(k)
    // a bot calling from another chat than before: its pokes go to that chat from now on, unless it has a chat for
    // this film (it stays there; join moves it to that chat's compacted continuation)
    const was = id ? p.agentById(id) : undefined
    if (force || !id || !p.touch(id) || (info.kind === 'hermes' && info.sessionId && was?.sessionId !== info.sessionId && (!was?.chat || (!!was.chatName && !!info.chatTitle?.startsWith(was.chatName))))) {
      const kind: AgentKind = info.kind ?? (info.socket || info.sessionId ? 'claude-code' : 'mcp')
      id = p.join({ ...info, kind, name: info.name || (kind === 'claude-code' ? 'Claude' : 'Agent') }).id
      this.joined.set(k, id)
    }
    return id
  }

  async call(name: string, a: Record<string, unknown>, info: AgentInfo): Promise<Out> {
    return (await this.callFor(name, a, info)).out
  }

  /** The production an agent's call went to, a Hermes bot's (no folder here: it names one or starts one) or a local agent's (by its folder). */
  private productionFor(name: string, a: Record<string, unknown>, info: AgentInfo): Production {
    const str = (k: string) => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string).trim() : undefined)
    if (info.kind === 'hermes') {
      const named = str('production') ?? (a.start === true ? str('title') : undefined)
      let p = named ? this.hub.byTitle(named) : this.hub.forAgent(info)
      if (!p && name === 'studio_join' && a.start === true) p = this.hub.startRemote(str('title') ?? named ?? 'New production')
      if (!p)
        throw new Error(
          named
            ? `No CollaborativeIA Studio production is called "${named}". Join with start=true and that title to start it, or ask the person which one.`
            : 'No CollaborativeIA Studio production is open. Join with start=true and a title to start one when the person asks you to, or ask them to open one in Studio.'
        )
      return p
    }
    const cwd0 = info.cwd && isAbsolute(info.cwd) ? info.cwd : null
    // as for a bot: the production's name, or with start=true the title it would start under
    const named = name === 'studio_join' ? (str('production') ?? (a.start === true ? str('title') : undefined)) : undefined
    const who = info.sessionId ?? `${info.pid ?? ''}:${info.cwd ?? ''}:${info.name ?? ''}`
    const kept = this.chose.get(who)
    // a name goes first, as for a bot; start=true only starts one when no production has that name
    const byName = named ? this.hub.byTitle(named) : undefined
    let p = byName ?? (info.production ? this.hub.byId(info.production) : ((kept && name !== 'studio_join' ? this.hub.byId(kept) : undefined) ?? this.hub.forAgent(info)))
    if (named && !byName && a.start !== true) throw new Error(`No CollaborativeIA Studio production is called "${named}". Ask the person which one, or join without a name for the one open in Studio.`)
    const near = p && cwd0 && !relative(p.folder, cwd0).startsWith('..')
    if (name === 'studio_join' && a.start === true && !byName && cwd0 && !near) p = this.hub.start(cwd0, str('title') ?? named)
    // a name nothing answers to never lands the agent quietly in the folder's production instead
    else if (named && !byName && str('production'))
      throw new Error(
        near
          ? `No CollaborativeIA Studio production is called "${named}", and this folder already belongs to "${p!.title}". Join that one by its name, or start yours from a folder of its own.`
          : `No CollaborativeIA Studio production is called "${named}", and there's no folder to start it in. Ask the person which one, or start it from the folder it should live in.`
      )
    if (!p) throw new Error('No CollaborativeIA Studio production is open for this folder. Call studio_join with start=true to start one here, or ask the person to open the folder in CollaborativeIA Studio.')
    if (name === 'studio_join') this.chose.set(who, p.id)
    return p
  }

  async callFor(name: string, a: Record<string, unknown>, info: AgentInfo): Promise<{ production: Production; out: Out }> {
    const p = this.productionFor(name, a, info)
    return { production: p, out: await this.run(p, name, a, info) }
  }

  private async run(p: Production, name: string, raw: Record<string, unknown>, info: AgentInfo): Promise<Out> {
    const tool = STUDIO_TOOLS.find(t => t.name === name)
    const a = tool ? argsFromText(tool.inputSchema as SchemaLike, raw) : raw
    const remote = info.kind === 'hermes'
    const agent = this.ensure(p, info, name === 'studio_join')
    const cwd = !remote && info.cwd && isAbsolute(info.cwd) ? info.cwd : p.folder
    const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : undefined)
    const out = await (async (): Promise<Out> => {
    switch (name) {
      case 'studio_join':
        return remote
          ? { production: p.title, you: agent, brief: p.brief(true, { agent, from: info.sessionId }), ...p.handover(true), plan_reference: planReference() }
          : { production: p.title, folder: p.folder, you: agent, brief: p.brief(false, { agent }), ...p.handover(), plan_reference: planReference() }
      case 'studio_page': {
        const page = str('page')?.trim()
        if (a.text !== undefined && typeof a.text !== 'string') throw new Error('text is the page in Markdown, as text')
        if (page && typeof a.text === 'string') {
          const writer = p.touch(agent)
          const r = p.writePage(writer?.name ?? 'an agent', page, a.text, { append: a.append === true, agent: writer?.id })
          return { ok: true, ...r }
        }
        if (!page && typeof a.text === 'string') throw new Error('page is the page to write, e.g. "Start here"')
        return p.pageFor(page || undefined, typeof a.version === 'number' ? Math.floor(a.version) : undefined) as Out
      }
      case 'studio_notes':
        return p.openNotes(agent) as unknown as Out
      case 'studio_ack': {
        const r = await p.ack(agent, str('id') ?? '', str('summary') ?? '', a.done !== false)
        if (!r) throw new Error(`no open note ${str('id')} for you; studio_notes lists yours`)
        return r as unknown as Out
      }
      case 'studio_reply': {
        const id = str('id')?.trim() || undefined
        // a bot with a chat for this film says what's about the whole film there, in its own words
        const pinned = !id ? p.agentById(agent) : undefined
        if (pinned?.chat) throw new Error(`id is the note you answer. Say anything about the whole film in your chat for this film${(pinned.chatName ?? filmChatTitle(p.title)) ? ` ("${pinned.chatName ?? filmChatTitle(p.title)}")` : ''}: the person reads it in Studio's Room.`)
        // an agent Studio runs talks with the person in its own conversation, shown whole in the Room
        if (pinned && roomTalk(pinned) === 'stream') throw new Error('id is the note you answer. Say anything about the whole film in plain words in this conversation: the person reads it in Studio\'s Room and answers you here.')
        const n = p.say(agent, id, str('text') ?? '')
        if (!n) throw new Error(id ? `no note ${id} for you; ${remote ? 'notes' : 'studio_notes'} lists yours` : 'text is what you want to say')
        return { ok: true, note: n.id }
      }
      case 'studio_suggest': {
        p.touch(agent)
        const n = await p.suggest(agent, a, { files: !remote })
        return { ok: true, note: n.id, what: describeAnchor(n), ...(n.suggest?.plan ? { checked: 'the plan change holds; the person can try it' } : {}) }
      }
      case 'studio_publish': {
        const f = resolve(cwd, str('path') ?? '')
        if (!existsSync(f) || !statSync(f).isFile()) throw new Error(`no such file: ${f}`)
        const by = p.touch(agent)?.name ?? 'an agent'
        const e = p.publish(by, f, { title: str('title') || basename(f), slot: str('slot'), note: str('note'), agent, saidApproved: a.approved_in_chat === true, prompt: str('prompt'), tool: str('tool'), role: str('role'), sourceCut: str('source_cut') })
        return {
          id: e.id,
          slot: e.slot,
          title: e.title,
          version: e.version,
          unchanged: e.unchanged ?? false,
          approved: e.approved,
          ...(e.role ? { role: e.role } : {}),
          ...(e.sourceCut ? { source_cut: e.sourceCut } : {}),
          // agents leave the optional prompt out more often than not, and the person then never sees what made it
          ...(e.mine
            ? {}
            : !e.prompt
              ? { prompt_missing: 'No prompt given. If a generator made this, publish the same file again with prompt (and tool): it is kept on this version, and the person sees it beside it.' }
              : !e.tool
                ? { prompt_missing: 'No tool given. Publish the same file again with tool, the generator the prompt was for: it is kept on this version, beside the prompt.' }
                : {})
        }
      }
      case 'studio_classify': {
        const by = p.touch(agent)?.name ?? 'an agent'
        const c = p.classify(str('slot') ?? '', str('role'), { sourceCut: str('source_cut'), version: a.version })
        p.log(`${by} classified “${c.slot}” as ${c.role}${c.sourceCut ? ` (from Cut ${c.sourceCut})` : ''}`)
        const { sourceCut, ...rest } = c
        return { ok: true, ...rest, ...(sourceCut ? { source_cut: sourceCut } : {}) }
      }
      case 'studio_need': {
        p.touch(agent)
        const n = p.need(agent, a)
        return { ok: true, slot: n.slot, waiting: 'the person makes it elsewhere and drops it on that slot in Studio; you are told when they do' }
      }
      case 'studio_find': {
        const q = (str('query') ?? '').toLowerCase()
        return {
          assets: p
            .shelfView()
            .filter(e => !q || `${e.title} ${e.slot} ${e.note} ${e.by} ${e.prompt ?? ''}`.toLowerCase().includes(q))
            .map(e => ({ title: e.title, slot: e.slot, version: e.version, approved: e.approved, by: e.by, kind: e.kind, note: e.note || undefined, ...(e.prompt ? { prompt: e.prompt } : {}), ...(e.tool ? { tool: e.tool } : {}), ...(e.fps ? { fps: e.fps } : {}), ...(e.role ? { role: e.role } : {}), ...(e.sourceCut ? { source_cut: e.sourceCut } : {}) }))
        }
      }
      case 'studio_fetch': {
        const e = p.pickAsset(str('slot') ?? '', typeof a.version === 'number' ? a.version : undefined)
        if (!e) throw new Error(`nothing on the shelf called ${str('slot')}; ${remote ? 'find' : 'studio_find'} lists what is there`)
        const fileName = `${(e.slot || e.title).replace(/[^\w.-]+/g, '-').toLowerCase()}${extname(e.file)}`
        // a bot elsewhere gets the bytes through its plugin (hermes.ts uploads `upload`); never a path on this computer
        if (remote) return { upload: e.file, file: fileName, title: e.title, version: e.version, approved: e.approved }
        const dest = resolve(cwd, str('dest') ?? (existsSync(join(cwd, 'public')) ? join('public', fileName) : fileName))
        const inside = relative(cwd, dest)
        if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('dest must be inside your project folder')
        mkdirSync(dirname(dest), { recursive: true })
        copyFileSync(e.file, dest)
        return { wrote: dest, title: e.title, version: e.version, approved: e.approved }
      }
      case 'studio_status':
        p.setStatus(agent, (str('text') ?? '').slice(0, 200), cleanSteps(a.steps))
        return { ok: true }
      case 'studio_sources': {
        if (a.copies !== undefined) p.markCopies(a.copies, { files: !remote, by: p.touch(agent)?.name ?? 'an agent' })
        const words = (str('query') ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const kind = str('kind')
        const all = p.sources()
        const shown = all.filter(x => (!kind || x.kind === kind) && words.every(w => `${x.name} ${x.file}`.toLowerCase().includes(w)))
        const hidden = all.reduce((n, x) => n + (x.copies?.length ?? 0), 0)
        // a bot elsewhere gets the paths as the plan writes them, never this computer's
        const local = (f: string) => (remote && isAbsolute(f) ? basename(f) : f)
        return {
          sources: shown.map(x => ({ ...x, file: local(x.file), ...(x.copies ? { copies: x.copies.map(local) } : {}) })),
          ...(shown.length < all.length ? { left_out: `${all.length - shown.length} of ${all.length} sources don't match` } : {}),
          ...(hidden ? { copies_hidden: hidden } : {})
        }
      }
      case 'studio_transcript':
        return p.transcript(str('source') ?? '', a.segments, { files: !remote, by: p.touch(agent)?.name ?? 'an agent' }) as unknown as Out
      case 'studio_board':
        if (a.beats !== undefined || a.idea !== undefined) return p.setBoardFrom(a.beats, p.touch(agent)?.name ?? 'an agent', a.idea) as unknown as Out
        return p.boardView() as unknown as Out
      case 'studio_plan': {
        const by = p.touch(agent)?.name ?? 'an agent'
        if (a.dry_run === true) return p.dryRunPlan(a, { files: !remote }) as unknown as Out
        const before = p.plan().scenes.map(x => x.id)
        const linked = changesPlan(a, remote) ? p.setPlanFrom(a, { files: !remote, by }) : {}
        // a whole-plan replace (or a remove) says which scenes it took out, so a dropped one is never a surprise
        const now = new Set(p.plan().scenes.map(x => x.id))
        const dropped = before.filter(id => !now.has(id))
        const lag = p.outOfStep()
        return { ...(p.planView() as unknown as Out), ...(dropped.length ? { dropped } : {}), ...(lag.length ? { out_of_step: lag } : {}), ...('linked' in linked && linked.linked ? { linked: linked.linked } : {}) }
      }
      case 'studio_rhythm':
        return (await p.rhythmView(a, { files: !remote })) as unknown as Out
      case 'studio_frames':
        return (await p.framesFor(a)) as unknown as Out
      case 'studio_stage_state':
        return p.stageState() as unknown as Out
      case 'studio_kit': {
        if (remote) throw new Error('Scenes written in code need an agent on the person\'s computer for now: publish clips and lay them out with plan.')
        const dest = resolve(cwd, str('dest') ?? join('src', KIT_FILE))
        const inside = relative(cwd, dest)
        if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('dest must be inside your project folder')
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, KIT_SOURCE)
        return {
          wrote: dest,
          next: `Import attachStudio from it in the scene's entry and call it once the timeline exists, e.g. attachStudio({ dur: tl.duration(), seek: t => { tl.pause().time(t, false) }, tl, w: 1920, h: 1080 }) (w and h: the frame's size). Give each scene its own file under a scenes${sep} folder and read the scene id from the page's ?s= parameter, so Studio can show and render each scene by itself. List the scenes in .conduit-studio${sep}cut.json, with the dev server's address: { "page": "http://127.0.0.1:5173/", "scenes": [{ "id": "intro" }], "music": null }.`
        }
      }
      default:
        throw new Error(`unknown tool ${name}`)
    }
    })()
    // what the person would see it do, for the Room to show while it's idle
    const did = didOf(name, a, out, remote)
    if (did) p.did(agent, did)
    return out
  }
}

/** The studio_plan keys that change the plan; a call with none of them only reads it. */
const PLAN_KEYS = ['scenes', 'edit', 'remove', 'link', 'rate', 'music', 'page', 'musicIn', 'musicGain', 'musicFadeIn', 'musicFadeOut', 'audio', 'set']
/** A bot on another computer can't give a scene a page (a file), so `page` alone from it changes nothing. */
const changesPlan = (a: Record<string, unknown>, remote: boolean) => PLAN_KEYS.some(k => a[k] !== undefined && !(remote && k === 'page'))

/** What a tool call did that the person would see, when it did something (a read does nothing). */
export function didOf(name: string, a: Record<string, unknown>, out: Out, remote = false): Omit<AgentDid, 'at'> | null {
  const s = (v: unknown) => (typeof v === 'string' ? v : undefined)
  switch (name) {
    case 'studio_ack':
      // closing it again changes nothing; keeping it open is an answer on the note, not a close
      return out.already ? null : a.done === false ? { kind: 'reply' } : { kind: 'ack' }
    case 'studio_reply':
      // with no note named, it is a word on the whole film
      return { kind: typeof a.id === 'string' && a.id.trim() ? 'reply' : 'film' }
    case 'studio_suggest':
      return { kind: 'suggest', what: s(a.text) }
    case 'studio_publish':
      return out.unchanged ? null : { kind: 'publish', what: `${s(out.title) ?? ''} v${String(out.version ?? 1)}` }
    case 'studio_need':
      return { kind: 'need', what: s(a.slot) }
    case 'studio_plan':
      return out.dry_run === true ? null : changesPlan(a, remote) ? { kind: 'plan' } : null
    case 'studio_classify':
      return { kind: 'plan', what: `classified ${s(a.slot) ?? ''} as ${s(a.role) ?? ''}` }
    case 'studio_board':
      return a.beats !== undefined || a.idea !== undefined ? { kind: 'board' } : null
    case 'studio_page':
      return s(a.text) !== undefined ? { kind: 'page', what: s(a.page) } : null
    case 'studio_transcript':
      return a.segments !== undefined ? { kind: 'transcript', what: s(a.source) } : null
    default:
      return null
  }
}

/**
 * A clip on the Stage: a video that answers the Stage's messages as a scene
 * page with the Studio hook does (ready, time, seek, play, pause; no objects),
 * shown in the production's frame, letterboxed.
 */
function clipPage(src: string, size: { w: number; h: number }): string {
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100vw;height:100vh;object-fit:contain;display:block}</style>
<video id="v" src="${src}" preload="auto" playsinline muted></video>
<script>
const v = document.getElementById('v'), W = ${size.w}, H = ${size.h}
const say = m => parent.postMessage(Object.assign({ studio: '' }, m), '*')
const time = () => say({ studio: 'time', t: v.currentTime, playing: !v.paused, ended: v.ended })
v.addEventListener('loadedmetadata', () => say({ studio: 'ready', w: W, h: H, dur: v.duration }))
v.addEventListener('seeked', time)
v.addEventListener('pause', time)
v.addEventListener('ended', time)
v.addEventListener('error', () => say({ studio: 'error', message: 'This clip doesn’t play here (' + ((v.error && v.error.message) || 'unsupported format') + ').' }))
const tick = () => { if (!v.paused) { time(); requestAnimationFrame(tick) } }
v.addEventListener('play', () => requestAnimationFrame(tick))
addEventListener('message', e => {
  if (e.source !== parent) return
  const m = e.data || {}
  if (m.studioCmd === 'seek') { v.pause(); v.currentTime = Math.max(0, Math.min(v.duration || 0, +m.t || 0)) }
  if (m.studioCmd === 'play') v.play().catch(() => {})
  if (m.studioCmd === 'pause') v.pause()
  if (m.studioCmd === 'objects') say({ studio: 'objects', list: [] })
})
</script>`
}


/**
 * Sends a file (or a stretch of it), and closes it once the answer ends or the player leaves partway, as it does at
 * each seek and clip change. A file left open can't be deleted on Windows, where the Cuts tidied away piled up.
 */
function answer(res: ServerResponse, file: string, start = 0, end = Infinity): void {
  pipeline(createReadStream(file, { start, end }), res, e => {
    if (e && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.warn(`CollaborativeIA Studio: ${basename(file)} stopped partway:`, e.message)
  })
}

/** The host's answer to a streamed stretch, passed on to the window's player as it arrives. */
function relay(res: ServerResponse, response: Response, type: string): void {
  const headers: Record<string, string> = { 'content-type': response.headers.get('content-type') ?? type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' }
  for (const name of ['content-length', 'content-range']) {
    const value = response.headers.get(name)
    if (value) headers[name] = value
  }
  res.writeHead(response.status, headers)
  if (!response.body) {
    res.end()
    return
  }
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>)
  body.on('error', () => res.destroy())
  res.on('close', () => body.destroy())
  body.pipe(res)
}
function send(res: ServerResponse, status: number, b: object): void {
  if (res.headersSent) return void res.end()
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(b))
}

function body(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > 4 << 20) {
        fail(new Error('too big'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')))
    req.on('error', fail)
  })
}
