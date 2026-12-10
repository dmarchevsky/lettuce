import { useEffect, useRef, useState } from "react";
import {
  attachmentStamp,
  formatBytes,
  isImageFile,
  MAX_FILES_PER_MESSAGE,
  MAX_IMAGES_PER_MESSAGE,
  type PreparedFile,
  type PreparedImage,
  plainFileName,
  prepareImages,
  selectFiles,
  workspaceAttachmentPath,
} from "../lib/attachments.ts";
import {
  clampComposerHeight,
  readComposerHeight,
  writeComposerHeight,
} from "../lib/composer-height.ts";
import { clearDraft, readDraft, writeDraft } from "../lib/draft.ts";
import {
  AT_DRAFT,
  caretAllowsHistory,
  type HistoryCursor,
  historyDown,
  historyUp,
} from "../lib/input-history.ts";
import { enterSends } from "../lib/input-mode.ts";
import {
  activeFilterCount,
  type FilterDetail,
  type FilterGroup,
  pendingCompactStartedAt,
  type TranscriptEntry,
} from "../lib/messages.ts";
import type { QueuedItem } from "../lib/queue-actions.ts";
import { parseResponseFormat, type ResponseFormat } from "../lib/structured-output.ts";
import type { LiveSubagent } from "../lib/subagents.ts";
import { uploadWorkspaceFile } from "../lib/upload.ts";
import type { TurnUsage } from "../lib/usage.ts";
import {
  clearsToNewConversation,
  matchSlashCommands,
  PERMISSION_MODES,
  type PermissionMode,
  parseSlashCommand,
  type SlashCommand,
} from "../lib/workspace.ts";
import { FilterSheet, PermissionSheet, StructuredOutputSheet } from "./ComposerSheets.tsx";
import { Icon } from "./Icon.tsx";
import { WorkingLine } from "./WorkingLine.tsx";

/** Everything the working line reads; see `lib/working.ts`. */
export interface TurnSnapshot {
  entries: readonly TranscriptEntry[];
  queue: readonly QueuedItem[];
  cwd: string | null;
  turnStartedAt: number | null;
  lastActivityAt: number | null;
  usage: TurnUsage | null;
  /** The working line's patient witness: the loop said this turn is inside a
   * model call; see `modelCallActive` in `lib/working.ts`. */
  modelCallActive: boolean;
  /** Live subagent snapshots; the working line shows a delegated child's activity from these. */
  liveSubagents: Record<string, LiveSubagent>;
}

/** The tray's one count line: `2 images · 1 file`, whichever kinds are there. */
function countLine(images: number, files: number): string {
  const parts: string[] = [];
  if (images > 0) parts.push(`${images} image${images === 1 ? "" : "s"}`);
  if (files > 0) parts.push(`${files} file${files === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** Neither kind has room left (and a file needs a conversation to live in). */
/** Both halves full (or no workspace to write into): the picker can do nothing. */
function trayFull(images: number, files: number, hasWorkspace: boolean): boolean {
  const imagesFull = images >= MAX_IMAGES_PER_MESSAGE;
  const filesFull = files >= MAX_FILES_PER_MESSAGE || !hasWorkspace;
  return imagesFull && filesFull;
}

/** One sentence for the button's tooltip and its accessible name. */
function attachTitle(images: number, files: number, hasWorkspace: boolean): string {
  if (!hasWorkspace) return "Attach files — open a conversation first";
  return `Attach files (${images}/${MAX_IMAGES_PER_MESSAGE} images, ${files}/${MAX_FILES_PER_MESSAGE} files)`;
}

interface Props {
  disabled: boolean;
  processing: boolean;
  /**
   * `<agentId>::<conversationId>`, or `null` with no conversation selected.
   * The composer unmounts on every tab switch, so what was typed is kept
   * under this key and restored on the way back. See `lib/draft.ts`.
   */
  draftKey: string | null;
  onSend: (
    text: string,
    responseFormat: ResponseFormat | null,
    images: PreparedImage[],
    files: PreparedFile[],
  ) => void;
  /**
   * Prepared images staged for the next message, owned by the caller so the
   * tray survives this component unmounting on a tab switch — the same
   * treatment `structuredText` gets. Cleared on conversation switch.
   */
  attachments: PreparedImage[];
  onAttachmentsChange: (next: PreparedImage[]) => void;
  /**
   * Files already written into the agent's workspace, waiting for the next
   * message. Owned by the caller for the same reason as `attachments`: a tab
   * switch must not lose a file someone waited on an upload for.
   */
  files: PreparedFile[];
  onFilesChange: (next: PreparedFile[]) => void;
  /**
   * Structured-output state, owned by the caller so it survives this component
   * unmounting on a tab switch. `structuredText` is the schema as typed;
   * `structuredEnabled` decides whether the next send carries it.
   * `structuredSupported` is the `structured_outputs` capability — the
   * control is hidden without it.
   */
  structuredText: string;
  structuredEnabled: boolean;
  structuredSupported: boolean;
  onStructuredChange: (text: string, enabled: boolean) => void;
  onAbort: () => void;
  /** A stop was accepted but the turn has not ended yet. */
  stopping: boolean;
  /** Live turn state behind the working line; see `WorkingLine.tsx`. */
  turn: TurnSnapshot;
  filters: ReadonlySet<FilterGroup>;
  /** The detail switches, as the list of what is OFF (empty = all shown). */
  hiddenDetails: ReadonlySet<FilterDetail>;
  onToggleFilter: (group: FilterGroup) => void;
  onToggleDetail: (detail: FilterDetail) => void;
  onClearFilters: () => void;
  /** Transcript timestamps; the toggle lives in the filter sheet. */
  showTimestamps: boolean;
  onShowTimestamps: (show: boolean) => void;
  permissionMode: PermissionMode | null;
  onPermissionMode: (mode: PermissionMode) => void;
  commands: SlashCommand[];
  onRunCommand: (id: string, args?: string) => void;
  /** A typed `/clear` — the CLI habit — starts a fresh conversation instead of sending the word. */
  onNewConversation: () => void;
  onOpenModels: () => void;
  modelsDisabled: boolean;
  /** The model in force for this conversation; shown on the button on desktop. */
  modelLabel: string | null;
  /**
   * The thinking level in force, labelled (`High`, `Off`) or null when nothing
   * stores one. It is not painted on the button — the name already overflows 14ch
   * on desktop and is hidden outright on a phone — but it is what the button says,
   * so the level in force is readable without opening the sheet.
   */
  modelLevel: string | null;
  /** This conversation's past user messages, oldest first, for ↑/↓ recall. */
  history: readonly string[];
  /**
   * Text to put in the box — "Edit" on your last message. Applied once, then
   * `onPrefillApplied` clears it: the composer unmounts on a tab switch, and a
   * request still standing would overwrite the draft on every remount.
   */
  prefill: string | null;
  onPrefillApplied: () => void;
}

type OpenSheet = "filters" | "permissions" | "structured" | null;

/** The composer grows with its text up to this height, then scrolls. */
const MAX_TEXTAREA_HEIGHT = 160;

/**
 * Size the box to its text — unless the user has pinned a height by dragging
 * the grip, in which case the box holds that height and scrolls inside.
 * `scrollHeight` is rounded to a whole pixel while the content is not (16px ×
 * 1.4 lines plus padding is 30.4px), so a box sized to it sits a fraction
 * short — and with `overflow-y: auto` that drew a scrollbar on a single line.
 * It scrolls only once it has stopped growing.
 */
function fitToContent(textarea: HTMLTextAreaElement, manual: boolean): void {
  if (manual) {
    textarea.style.overflowY = "auto";
    return;
  }
  textarea.style.height = "auto";
  const height = textarea.scrollHeight;
  textarea.style.height = `${Math.min(height, MAX_TEXTAREA_HEIGHT)}px`;
  textarea.style.overflowY = height > MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
}

/**
 * What the model button says out loud: the model, and the thinking level running
 * with it when one is stored. Kept as a function so the tooltip and the accessible
 * name cannot drift apart, and so an unknown level says its own name rather than
 * leaving the button to imply the endpoint decides.
 */
export function modelDescription(label: string | null, level: string | null): string {
  if (!label) return "Model for this conversation";
  return level ? `Model: ${label} · ${level}` : `Model: ${label}`;
}

/**
 * The single control surface for a turn: the textarea plus one row of controls
 * beneath it. Everything that used to sit in a chip row above the transcript
 * lives here instead — on a phone that row cost a whole line of vertical space
 * and put the model picker as far from the input as it could be.
 */
export function Composer({
  disabled,
  processing,
  draftKey,
  onSend,
  onAbort,
  stopping,
  turn,
  filters,
  hiddenDetails,
  onToggleFilter,
  onToggleDetail,
  onClearFilters,
  showTimestamps,
  onShowTimestamps,
  permissionMode,
  onPermissionMode,
  commands,
  onRunCommand,
  onNewConversation,
  onOpenModels,
  modelsDisabled,
  modelLabel,
  modelLevel,
  history,
  prefill,
  onPrefillApplied,
  structuredText,
  structuredEnabled,
  structuredSupported,
  onStructuredChange,
  attachments,
  onAttachmentsChange,
  files,
  onFilesChange,
}: Props) {
  const [value, setValue] = useState(() => (draftKey ? readDraft(draftKey) : ""));
  const [sheet, setSheet] = useState<OpenSheet>(null);
  /** How many switches are off, groups and details together — what the badge counts. */
  const filterCount = activeFilterCount(filters, hiddenDetails);
  /** One string for the JSON toggle's tooltip and its accessible name, so the
   * two cannot drift into "is required" / "required". */
  const structuredLabel = structuredEnabled
    ? "JSON output is required for the next message"
    : "Require JSON output";
  const [highlight, setHighlight] = useState(0);
  /** Escape closes the popover without clearing what was typed. */
  const [dismissed, setDismissed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const suggestionListRef = useRef<HTMLUListElement>(null);
  /**
   * A height pinned by dragging the box's top grip, in CSS pixels; `null` is
   * auto-fit. Reflected in state only to restyle the textarea, and remembered
   * on the device (see `lib/composer-height.ts`) — a resize is ergonomic
   * preference, not conversation state.
   */
  const [manualHeight, setManualHeight] = useState<number | null>(() => readComposerHeight());
  const manualRef = useRef<number | null>(manualHeight);
  /** Live drag state: where the pointer and the box were when the grip bit. */
  const resizeDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  /**
   * Position in `history`. A ref: moving through history re-renders through
   * `value` anyway. The saved draft lives here, not in draft storage, so the
   * stored draft is always what was typed — never a recalled message.
   */
  const cursorRef = useRef<HistoryCursor>(AT_DRAFT);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /**
   * Mirror of the `attachments` prop for async callbacks: a second drop that
   * lands while the first is still encoding must append to what the first
   * added, not to the list as it was when this render was drawn.
   */
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  /** The same mirror for the uploaded files, for two picks in one breath. */
  const filesRef = useRef(files);
  filesRef.current = files;
  /**
   * The conversation this tray belongs to, as of the current render. An upload
   * finishing after a conversation switch must not stage a path into the wrong
   * agent's message, so every awaited step checks this before writing back.
   */
  const stageRef = useRef(draftKey);
  stageRef.current = draftKey;
  /** `prepareImages` is decode + encode on the main thread; say so while it runs. */
  const [preparing, setPreparing] = useState(false);
  /**
   * Uploads in flight, each with the percent the browser last reported. A
   * several-megabyte file on a phone network takes long enough that silence
   * reads as broken, and `uploadWorkspaceFile` reports progress.
   */
  const [uploads, setUploads] = useState<
    { id: number; name: string; bytes: number; percent: number; asImage: boolean }[]
  >([]);
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;
  const uploadIdRef = useRef(0);
  /** One line per rejected file from the last add attempt; cleared by the next one. */
  const [attachErrors, setAttachErrors] = useState<string[]>([]);

  /** Persist every edit so a tab switch (which unmounts this) does not lose it. */
  const remember = (next: string) => {
    if (draftKey) writeDraft(draftKey, next);
  };

  /**
   * Offer files to the tray: the picker, a clipboard paste (the primary mobile
   * path — phone keyboards paste screenshots here) and a drag-drop all funnel
   * through this. Rejections never throw away the accepted ones.
   */
  const addFiles = async (picked: readonly File[]): Promise<void> => {
    if (picked.length === 0) return;
    const errors: string[] = [];
    const stage = stageRef.current;
    /** False once the conversation moved on: nothing this call stages is hers. */
    const stillHere = () => stageRef.current === stage;

    // An upload already running is part of the message, so it counts against every
    // cap below; otherwise two picks in one breath stage twice the limit.
    const inFlight = () => {
      const pending = uploadsRef.current.filter((item) => !item.asImage);
      return {
        count: pending.length,
        bytes: pending.reduce((sum, item) => sum + item.bytes, 0),
      };
    };
    /** Files counted against the caps: a picture's copy counts as its image. */
    const countedFiles = (list: readonly PreparedFile[]) => list.filter((file) => !file.image);
    /** Write one file into the workspace and stage it, or say why it could not. */
    const stageFile = async (file: File, asImage: boolean, owner?: string) => {
      const cwd = turn.cwd;
      if (!cwd) return;
      uploadIdRef.current += 1;
      const id = uploadIdRef.current;
      setUploads((current) => [
        ...current,
        { id, name: plainFileName(file.name), bytes: file.size, percent: 0, asImage },
      ]);
      try {
        const answer = await uploadWorkspaceFile(
          workspaceAttachmentPath(cwd, file.name, attachmentStamp()),
          file,
          (percent) =>
            setUploads((current) =>
              current.map((item) => (item.id === id ? { ...item, percent } : item)),
            ),
          new AbortController().signal,
        );
        if (!stillHere()) return;
        // The picture this copy belongs to may have been taken back while the bytes
        // were on the wire; a lone copy of a photo nobody attached is not a file.
        if (owner && !attachmentsRef.current.some((item) => item.name === owner)) return;
        onFilesChange([
          ...filesRef.current,
          {
            // The plain name, not the raw one: a filename holding the block's tag
            // would put a second open tag inside it.
            name: plainFileName(file.name),
            path: answer.path || workspaceAttachmentPath(cwd, file.name, attachmentStamp()),
            bytes: answer.bytes || file.size,
            // A picture's copy is the same pick as its thumbnail, and the tray
            // shows it as one row.
            ...(asImage ? { image: true } : {}),
          },
        ]);
      } catch (cause) {
        if (stillHere()) {
          errors.push(`"${file.name}": ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      } finally {
        setUploads((current) => current.filter((item) => item.id !== id));
      }
    };

    // One affordance, two branches: what the image pipeline can take rides inline,
    // and still gets a copy on disk for a worker to open.
    const offered = picked.filter(isImageFile);
    const documents = picked.filter((file) => !isImageFile(file));

    const room = MAX_IMAGES_PER_MESSAGE - attachmentsRef.current.length;
    if (offered.length > 0) {
      if (room <= 0) {
        errors.push(`At most ${MAX_IMAGES_PER_MESSAGE} images per message — remove one first.`);
      } else {
        setPreparing(true);
        // Everything offered goes to `prepareImages`, not just what passes the
        // type gate: a dropped or force-picked non-image must name itself in the
        // tray, exactly like one that is too large.
        const batch = await prepareImages(offered.slice(0, room));
        setPreparing(false);
        errors.push(...batch.errors);
        if (offered.length > room) {
          errors.push(
            `Only ${room} more image${room === 1 ? "" : "s"} fit — the limit is ${MAX_IMAGES_PER_MESSAGE} per message.`,
          );
        }
        if (batch.images.length > 0 && stillHere()) {
          onAttachmentsChange([...attachmentsRef.current, ...batch.images]);
          // The copy is best effort: a picture that cannot be written still rides
          // inline, so the message is sendable and only the worker loses it. Two
          // pasted screenshots share a name, so each prepared image takes its own
          // source out of the pool rather than matching on the name.
          const pool = [...offered];
          for (const image of batch.images) {
            const at = pool.findIndex((file) => file.name === image.name);
            const source = at < 0 ? undefined : pool[at];
            if (!source) continue;
            pool.splice(at, 1);
            await stageFile(source, true, image.name);
          }
        }
      }
    }

    if (documents.length > 0) {
      if (!turn.cwd) {
        errors.push("Open a conversation to attach a file — it goes into that agent's workspace.");
      } else {
        const selection = selectFiles(documents, countedFiles(filesRef.current), inFlight());
        errors.push(...selection.errors);
        for (const file of selection.files) await stageFile(file, false);
      }
    }

    if (stillHere()) setAttachErrors(errors);
  };

  /** True while a file is still being written; sending waits for it. */
  const uploading = uploads.length > 0;

  // A file dropped anywhere else made the browser navigate to it and threw the
  // app away. Swallow every file drag; the composer's own drop handler runs
  // first on its subtree, this one is the safety net for the rest of the page.
  useEffect(() => {
    const swallow = (event: DragEvent) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, []);

  // Switching conversation without leaving the Chat tab keeps this mounted, so
  // the lazy initialiser above never re-runs — reload the draft for the new
  // conversation here. (Also runs on mount, harmlessly setting the same value.)
  useEffect(() => {
    setValue(draftKey ? readDraft(draftKey) : "");
    // A copy still on the wire belongs to the conversation it was picked in; the
    // write-back is guarded, so the row goes with it rather than hanging there.
    setUploads([]);
    cursorRef.current = AT_DRAFT;
    setHighlight(0);
    setDismissed(false);
    const textarea = textareaRef.current;
    if (!textarea) return;
    // A remembered manual height survives a conversation switch; only the
    // auto-fit box re-fits to the restored text.
    textarea.style.height = manualRef.current === null ? "auto" : `${manualRef.current}px`;
    // The restored value has not hit the DOM yet; grow to fit it after paint,
    // the same clamp `onChange` uses, so a multi-line draft is not squashed.
    const frame = requestAnimationFrame(() => {
      fitToContent(textarea, manualRef.current !== null);
    });
    return () => cancelAnimationFrame(frame);
  }, [draftKey]);

  // "Edit" on your last message: the text replaces what is in the box, ready to
  // change and send as a new message (a sent message cannot be rewritten).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per request, not per render.
  useEffect(() => {
    if (prefill === null) return;
    setValue(prefill);
    remember(prefill);
    cursorRef.current = AT_DRAFT;
    setDismissed(true);
    onPrefillApplied();
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    requestAnimationFrame(() => {
      fitToContent(textarea, manualRef.current !== null);
      textarea.setSelectionRange(prefill.length, prefill.length);
    });
  }, [prefill]);

  const suggestions = disabled || dismissed ? [] : matchSlashCommands(value, commands);
  const highlighted = suggestions.length > 0 ? Math.min(highlight, suggestions.length - 1) : -1;
  const active = highlighted >= 0 ? suggestions[highlighted] : undefined;

  // The list is scroll-capped (styles.css), but arrow keys move a highlight
  // without ever focusing an element, so nothing scrolls with them. Follow the
  // highlight the way a native select does: `nearest` scrolls the list, and
  // only scrolls the page if the list itself cannot reach the row.
  useEffect(() => {
    if (highlighted < 0) return;
    const item = suggestionListRef.current?.children[highlighted];
    if (item) (item as HTMLElement).scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  const reset = () => {
    setValue("");
    cursorRef.current = AT_DRAFT;
    if (draftKey) clearDraft(draftKey);
    setHighlight(0);
    setDismissed(false);
    const textarea = textareaRef.current;
    if (textarea) fitToContent(textarea, manualRef.current !== null);
  };

  /**
   * Put a recalled message (or the restored draft) in the box, sized to fit,
   * with the caret at the end — so a further ↓ continues at once and a further
   * ↑ first walks up through a multi-line message, as in a shell.
   */
  const recall = (next: string) => {
    setValue(next);
    // A recalled "/command" must not reopen the popover and steal the arrows.
    setDismissed(true);
    const textarea = textareaRef.current;
    if (!textarea) return;
    requestAnimationFrame(() => {
      fitToContent(textarea, manualRef.current !== null);
      textarea.setSelectionRange(next.length, next.length);
    });
  };

  /** Fill the box with a command name and leave the caret ready for its args. */
  const complete = (id: string) => {
    setValue(`/${id} `);
    remember(`/${id} `);
    setHighlight(0);
    textareaRef.current?.focus();
  };

  /**
   * Take a suggestion. One that declares arguments is completed rather than
   * fired: running it bare would hand the mod an empty `args` to work with.
   */
  const choose = (command: SlashCommand) => {
    if (command.args) {
      complete(command.id);
      return;
    }
    onRunCommand(command.id);
    reset();
  };

  /**
   * Drag the box's top grip to pin a height. Up is taller — the box grows by
   * however far the pointer moved up, clamped between one line and half the
   * viewport. The height commits (and is remembered) on release, not per move.
   */
  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    // Release the auto-grow clamp the moment the grip is held — it would
    // otherwise pin a drag at 160px — and take the scroll back from the page.
    textarea.style.maxHeight = "none";
    textarea.style.overflowY = "auto";
    resizeDragRef.current = { startY: event.clientY, startHeight: textarea.offsetHeight };
  };

  const dragResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    const textarea = textareaRef.current;
    if (!drag || !textarea) return;
    const next = clampComposerHeight(
      drag.startHeight + (drag.startY - event.clientY),
      window.innerHeight,
    );
    textarea.style.height = `${next}px`;
    textarea.style.overflowY = "auto";
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    resizeDragRef.current = null;
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const textarea = textareaRef.current;
    if (!textarea) return;
    const height = clampComposerHeight(textarea.offsetHeight, window.innerHeight);
    manualRef.current = height;
    setManualHeight(height);
    writeComposerHeight(height);
  };

  /** Double-click the grip: forget the height and let auto-fit have the box back. */
  const resetManualHeight = () => {
    manualRef.current = null;
    setManualHeight(null);
    writeComposerHeight(null);
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.maxHeight = "";
    textarea.style.height = "auto";
    requestAnimationFrame(() => fitToContent(textarea, false));
  };

  /**
   * When a `/compact` began, or null when none is running. This is also the only
   * thing that can notice a compaction that never reported back: an idle composer
   * gets no other render, so the clock ticks while a marker is held and the
   * working line unwinds itself once `pendingCompactStartedAt` refuses an expired
   * one.
   */
  const compactStartedAt = pendingCompactStartedAt(turn.entries);
  const [, tickCompacting] = useState(0);
  useEffect(() => {
    if (compactStartedAt === null) return;
    const timer = setInterval(() => tickCompacting((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [compactStartedAt]);

  /**
   * Send what is in the box — or run it, when it names a command.
   *
   * The app-server's message path never inspects a leading slash: that parsing
   * lives only in the CLI, and running a command over the protocol takes an
   * explicit `execute_command` frame. So without this branch a typed "/clear"
   * reaches the agent as a literal question. `parseSlashCommand` matches only
   * advertised ids, which is what keeps a pasted path a message.
   */
  const submit = () => {
    const text = value.trim();
    // Images and files make a message on their own; an empty box with a tray is
    // sendable. An upload still in flight is not: a path that does not exist yet
    // must never ride a message.
    if (
      (!text && attachments.length === 0 && files.length === 0) ||
      disabled ||
      preparing ||
      uploading
    )
      return;

    // A typed command never carries attachments — the tray stays put.
    const command = text ? parseSlashCommand(text, commands) : null;
    if (command) {
      onRunCommand(command.id, command.args);
      reset();
      return;
    }

    // The CLI habit, which has no command behind it any more (0.34.15 removed the remote `clear`).
    // A fresh conversation is what the app can honestly do: nothing is deleted, the old one keeps
    // its messages in the sidebar list. Checked after the command branch so that if the app-server
    // ever advertises `clear` again, the real command wins.
    if (clearsToNewConversation(text)) {
      onNewConversation();
      reset();
      return;
    }

    // Send is the primary action on a phone, where Enter is a newline key. With
    // the popover open it therefore has to do what Enter does on a hardware
    // keyboard — take the highlighted command — rather than hand the agent a
    // half-typed "/cl".
    if (active) {
      choose(active);
      return;
    }

    // A schema that stopped parsing between toggling and sending must not
    // silently ride along; drop it and let the turn go unstructured.
    const parsed = structuredEnabled ? parseResponseFormat(structuredText) : null;
    onSend(text, parsed?.value ?? null, attachments, files);
    reset();
    onAttachmentsChange([]);
    onFilesChange([]);
    setAttachErrors([]);
  };

  /**
   * Whether the box holds something sendable. While the agent works this is
   * the whole button decision: empty box → the button stops the turn; text →
   * the button sends it, and upstream queues whatever arrives mid-turn.
   */
  /**
   * What the caps count. A picture's workspace copy is the same pick as its
   * thumbnail, so it belongs to the image half; an upload still running is
   * already part of the message.
   */
  const fileCount = files.filter((file) => file.image !== true).length;
  const trayImages = attachments.length;
  const trayFiles = fileCount + uploads.filter((item) => !item.asImage).length;
  const hasContent =
    value.trim().length > 0 || attachments.length > 0 || files.length > 0 || uploads.length > 0;

  const modeLabel =
    PERMISSION_MODES.find((mode) => mode.id === permissionMode)?.label ?? "Permissions";

  /**
   * The send/stop action button. It is rendered twice — once in the input
   * field, once in the controls row — because desktop puts the verb in the
   * input line while the phone keeps it at the end of the controls row; CSS
   * shows exactly one of the two per platform (see `.composer-field`).
   * `where` picks the copy.
   */
  const actionButton = (where: "send-in" | "send-row") =>
    processing ? (
      hasContent ? (
        // Text in the box while the agent works: send stays send — it
        // queues (upstream drains whatever arrives mid-turn) and the
        // queue chip grows steer / edit / delete actions.
        <button
          type="submit"
          className={`glyph-btn go ${where}`}
          title="Queue this message"
          aria-label="Queue this message"
        >
          <Icon name="up" />
        </button>
      ) : stopping ? (
        // A second abort while the first is still unwinding is a
        // guaranteed no-op upstream (`handleAbortMessageInput` returns
        // early once the turn lifecycle is `cancelling`), so the button
        // stops offering it and pulses instead.
        <button
          type="button"
          className={`glyph-btn halt pending ${where}`}
          disabled
          title="Stopping…"
          aria-label="Stopping"
        >
          <Icon name="stop" />
        </button>
      ) : (
        <button
          type="button"
          className={`glyph-btn halt ${where}`}
          onClick={onAbort}
          title="Stop"
          aria-label="Stop generating"
        >
          <Icon name="stop" />
        </button>
      )
    ) : (
      <button
        type="submit"
        className={`glyph-btn go ${where}`}
        disabled={disabled || preparing || !hasContent}
        title="Send"
        aria-label="Send message"
      >
        <Icon name="up" />
      </button>
    );

  return (
    <>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onDragOver={(event) => {
          if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (files.length > 0) {
            event.preventDefault();
            void addFiles(files);
          }
        }}
      >
        {/* Above the textarea, not below: on a phone the on-screen keyboard
            owns the bottom half of the viewport, so a list rendered under the
            composer would open behind it. */}
        {active ? (
          <ul
            className="composer-suggestions picker"
            id="composer-suggestions"
            ref={suggestionListRef}
          >
            {suggestions.map((command, index) => (
              <li key={command.id}>
                <button
                  type="button"
                  id={`composer-suggestion-${command.id}`}
                  className={index === highlighted ? "active" : undefined}
                  // Mouse-down, not click: click lands after the textarea has
                  // lost focus and the popover has already unmounted.
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(command);
                  }}
                  onMouseEnter={() => setHighlight(index)}
                >
                  <strong>
                    /{command.id}
                    {command.args ? <span className="tag">{command.args}</span> : null}
                  </strong>
                  {command.description ? (
                    <span className="menu-row-desc">{command.description}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {processing || compactStartedAt !== null ? (
          // Above the box, not in the transcript: the transcript's own dots
          // scroll away, this one says what the agent is doing, how long, and
          // how fast — and why the button under it is red. It also shows while a
          // `/compact` runs, the one thing the harness does with no turn in
          // flight, which would otherwise look like an idle composer.
          <WorkingLine
            entries={turn.entries}
            queue={turn.queue}
            cwd={turn.cwd}
            stopping={stopping}
            turnStartedAt={turn.turnStartedAt}
            lastActivityAt={turn.lastActivityAt}
            compactStartedAt={compactStartedAt}
            usage={turn.usage}
            modelCallActive={turn.modelCallActive}
            liveSubagents={turn.liveSubagents}
            onAbort={onAbort}
          />
        ) : null}

        <div className="composer-box">
          {/* The box's top border doubles as the resize grip: drag for a
              pinned height, double-click for auto-fit. Pointer-only by
              design — auto-fit already serves anyone who never touches it,
              so it stays hidden from assistive tech. */}
          <div
            className="composer-resize"
            aria-hidden="true"
            title="Drag to resize · double-click for auto-fit"
            onPointerDown={beginResize}
            onPointerMove={dragResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={resetManualHeight}
          >
            <i />
          </div>
          {/* The field: tray, textarea and the verb form one bordered input
              box on desktop; on phone the wrapper dissolves (display:
              contents) and the box itself stays the input. */}
          <div className="composer-field">
            {/* Above the textarea so what you are about to send sits between
                you and the agent, not under the keyboard. Images and files share
                one tray: one affordance, two kinds of chip. */}
            {attachments.length > 0 ||
            files.length > 0 ||
            uploads.length > 0 ||
            preparing ||
            attachErrors.length > 0 ? (
              <div className="attach-tray">
                {attachments.map((image, index) => (
                  // Two chips may hold the same file name, and the tray only ever
                  // gains or drops at the end.
                  // biome-ignore lint/suspicious/noArrayIndexKey: name is not unique; the tray is append/remove-only
                  <span className="attach-chip" key={`${index}:${image.name}`}>
                    <img src={image.previewUrl} alt={image.name} />
                    <button
                      type="button"
                      className="attach-remove"
                      onClick={() => {
                        // Taking the picture back takes the copy of it too: it was
                        // one pick, and a worker has no use for a lone copy. Two
                        // pasted screenshots share a name, so only the first copy
                        // of that name goes, not every copy of it.
                        onAttachmentsChange(attachments.filter((_, i) => i !== index));
                        // Which copy belongs to which thumbnail is only knowable by
                        // name, so count instead: drop one only when there are more
                        // copies of that name than thumbnails of it surviving.
                        const survivors = attachments.filter(
                          (item, i) => i !== index && item.name === image.name,
                        ).length;
                        const copies = files.filter(
                          (item) => item.image === true && item.name === image.name,
                        ).length;
                        if (copies > survivors) {
                          const at = files.findIndex(
                            (item) => item.image === true && item.name === image.name,
                          );
                          if (at >= 0) onFilesChange(files.filter((_, i) => i !== at));
                        }
                      }}
                      title={`Remove ${image.name}`}
                      aria-label={`Remove ${image.name}`}
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                ))}
                {files
                  .filter((file) => file.image !== true)
                  .map((file, index) => (
                    <span
                      className="attach-chip file"
                      // Two picks of one file inside a second share its stamped path, so
                      // the row is keyed by its place and dropped by identity.
                      // biome-ignore lint/suspicious/noArrayIndexKey: the stamped path is not unique
                      key={`${index}:${file.path}`}
                      title={`${file.path} — the agent can open this or hand it to a worker`}
                    >
                      <Icon name="file" />
                      <span className="name">{file.name}</span>
                      <span className="bytes">{formatBytes(file.bytes)}</span>
                      <button
                        type="button"
                        className="attach-remove"
                        onClick={() => onFilesChange(files.filter((item) => item !== file))}
                        title={`Remove ${file.name}`}
                        aria-label={`Remove ${file.name}`}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  ))}
                {uploads.map((item) => (
                  <span
                    className="attach-chip file uploading"
                    key={item.id}
                    title={`Uploading ${item.name}`}
                  >
                    <Icon name="file" />
                    <span className="name">{item.name}</span>
                    <span className="bytes">{item.percent}%</span>
                  </span>
                ))}
                {preparing ? <span className="attach-note">Adding…</span> : null}
                {trayImages > 0 || trayFiles > 0 ? (
                  <span
                    className="attach-count"
                    title={`${trayImages} of ${MAX_IMAGES_PER_MESSAGE} images · ${trayFiles} of ${MAX_FILES_PER_MESSAGE} files`}
                  >
                    {countLine(trayImages, trayFiles)}
                  </span>
                ) : null}
                {attachErrors.map((line) => (
                  <span className="attach-error" key={line} role="alert">
                    {line}
                  </span>
                ))}
              </div>
            ) : null}
            <textarea
              ref={textareaRef}
              value={value}
              rows={1}
              className={manualHeight !== null ? "manual" : undefined}
              placeholder={disabled ? "Select a conversation" : "Message the agent…"}
              disabled={disabled}
              onPaste={(event) => {
                // A screenshot on the clipboard — the primary mobile attach path,
                // since phone keyboards paste images here rather than the box.
                const files = Array.from(event.clipboardData?.files ?? []);
                if (files.length > 0) {
                  event.preventDefault();
                  void addFiles(files);
                }
              }}
              onChange={(event) => {
                // Editing a recalled message makes it the draft.
                cursorRef.current = AT_DRAFT;
                setValue(event.target.value);
                remember(event.target.value);
                setHighlight(0);
                setDismissed(false);
                fitToContent(event.target, manualRef.current !== null);
              }}
              onKeyDown={(event) => {
                // An IME mid-composition owns every key; the send button is still
                // there for anyone who needs it. Safari fires the Enter that confirms
                // an IME word after `compositionend`, with `isComposing` already false
                // but `keyCode` 229, so that Enter would send a half-typed message.
                // Only Enter: some keyboards report 229 for ordinary keys, and the
                // popover's Tab/Escape/arrows and history recall must still work there.
                // The trade: Korean in Safari may take a second Enter to send.
                if (
                  event.nativeEvent.isComposing ||
                  (event.key === "Enter" && event.nativeEvent.keyCode === 229)
                )
                  return;

                if (active) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    setHighlight((highlighted + step + suggestions.length) % suggestions.length);
                    return;
                  }
                  if (event.key === "Tab") {
                    event.preventDefault();
                    complete(active.id);
                    return;
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setDismissed(true);
                    return;
                  }
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    (enterSends() || event.ctrlKey || event.metaKey)
                  ) {
                    // The popover is open, so Enter (or Ctrl/Cmd+Enter) takes the
                    // highlighted command rather than sending a half-typed name.
                    event.preventDefault();
                    choose(active);
                    return;
                  }
                }

                if (
                  (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                  !event.shiftKey &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey
                ) {
                  const target = event.currentTarget;
                  if (
                    caretAllowsHistory(
                      event.key,
                      target.value,
                      target.selectionStart,
                      target.selectionEnd,
                    )
                  ) {
                    const step =
                      event.key === "ArrowUp"
                        ? historyUp(history, cursorRef.current, value)
                        : historyDown(history, cursorRef.current);
                    if (step) {
                      event.preventDefault();
                      cursorRef.current = step.cursor;
                      recall(step.value);
                      return;
                    }
                  }
                }

                // Enter sends where `enterSends` says so; Shift+Enter is a newline.
                // Ctrl/Cmd+Enter sends on every device: no on-screen keyboard can type
                // it, so it only ever comes from a hardware keyboard — a Surface's, or
                // a Bluetooth one paired with a phone — where sending is what it means.
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  (enterSends() || event.ctrlKey || event.metaKey)
                ) {
                  event.preventDefault();
                  submit();
                }
              }}
              aria-controls={active ? "composer-suggestions" : undefined}
              aria-activedescendant={active ? `composer-suggestion-${active.id}` : undefined}
            />
            {actionButton("send-in")}
          </div>

          <div className="composer-row">
            {/* On the phone every control clusters by the send button, under
                the thumb; the switcher left this row for the phone bar's
                first slot, which names the agent with an avatar instead of
                an anonymous glyph. Desktop spreads the same controls into a
                plain band below the box — tools left, model right. */}
            <span className="spacer" />

            {/* The file input is invisible; the button is the label. No `accept`
                any more: the picker takes any file, so a phone offers the photo
                library and Files from the same press, and `multiple` matches how
                screenshots get grabbed. The tray sorts the pick into images and
                files and names anything it refuses. */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="attach-input"
              tabIndex={-1}
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? []);
                // Clear the input so picking the same file twice re-adds it.
                event.target.value = "";
                void addFiles(picked);
              }}
            />
            <button
              type="button"
              className="icon-button flat"
              disabled={disabled || trayFull(trayImages, trayFiles, Boolean(turn.cwd))}
              onClick={() => fileInputRef.current?.click()}
              title={attachTitle(trayImages, trayFiles, Boolean(turn.cwd))}
              aria-label={attachTitle(trayImages, trayFiles, Boolean(turn.cwd))}
            >
              <Icon name="attach" />
            </button>

            <button
              type="button"
              className={`icon-button flat${filterCount > 0 ? " on" : ""}`}
              onClick={() => setSheet("filters")}
              title={filterCount > 0 ? `Filters (${filterCount} active)` : "Filter the transcript"}
              aria-label={
                filterCount > 0 ? `Filters, ${filterCount} active` : "Filter the transcript"
              }
            >
              <Icon name="filter" />
              {filterCount > 0 ? <span className="badge">{filterCount}</span> : null}
            </button>

            {/* Icon only: the shield's colour carries the mode, ordered by how
              much the agent may do without asking. Colour is never the sole
              channel — the accessible name spells the mode out, and the sheet
              marks the current one. */}
            <button
              type="button"
              className={`icon-button flat mode-${permissionMode ?? "unknown"}`}
              disabled={disabled}
              onClick={() => setSheet("permissions")}
              title={`Permission mode: ${modeLabel}`}
              aria-label={`Permission mode: ${modeLabel}`}
            >
              <Icon name="shield" />
            </button>

            {structuredSupported ? (
              <button
                type="button"
                className={`icon-button flat${structuredEnabled ? " on" : ""}`}
                onClick={() => setSheet("structured")}
                title={structuredLabel}
                aria-label={structuredLabel}
              >
                <Icon name="braces" />
              </button>
            ) : null}

            <button
              type="button"
              className="icon-button flat model-btn"
              disabled={modelsDisabled}
              onClick={onOpenModels}
              title={modelDescription(modelLabel, modelLevel)}
              aria-label={modelDescription(modelLabel, modelLevel)}
            >
              <Icon name="model" />
              {modelLabel ? <span className="model-name">{modelLabel}</span> : null}
            </button>

            {actionButton("send-row")}
          </div>
        </div>
      </form>

      {sheet === "filters" ? (
        <FilterSheet
          active={filters}
          onToggle={onToggleFilter}
          hidden={hiddenDetails}
          onToggleDetail={onToggleDetail}
          onClear={onClearFilters}
          showTimestamps={showTimestamps}
          onShowTimestamps={onShowTimestamps}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet === "permissions" ? (
        <PermissionSheet
          current={permissionMode}
          onPick={onPermissionMode}
          onClose={() => setSheet(null)}
        />
      ) : null}

      {sheet === "structured" ? (
        <StructuredOutputSheet
          text={structuredText}
          enabled={structuredEnabled}
          onText={(next) => onStructuredChange(next, structuredEnabled)}
          onEnabled={(next) => onStructuredChange(structuredText, next)}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}
