export type TabKey = "notes" | "classes" | "makeups" | "announcements";

export interface NoteItem {
  id: string;
  course: string;
  title: string;
  date?: string;
  weekday?: string;
  url: string;
  filePath?: string;
  fileName?: string;
  fileSize?: number;
  kind: "file" | "link";
  description?: string;
  createdAt: string;
}

export interface ClassItem {
  id: string;
  course: string;
  title: string;
  date?: string;
  weekday: string;
  startTime: string;
  endTime?: string;
  location?: string;
  instructor?: string;
  description?: string;
  createdAt: string;
}

export interface MakeupItem extends ClassItem {
  date: string;
}

export interface AnnouncementItem {
  id: string;
  text: string;
  title?: string;
  pinned?: boolean;
  pinnedAt?: string;
  createdAt: string;
}

export interface SiteData {
  updatedAt: string;
  notes: NoteItem[];
  classes: ClassItem[];
  makeups: MakeupItem[];
  announcements: AnnouncementItem[];
}

export type FlowType = "note" | "class" | "makeup" | "announcement";

export type WizardStep =
  | "course"
  | "title"
  | "weekday"
  | "date"
  | "time"
  | "location"
  | "instructor"
  | "description"
  | "attachment"
  | "announcement_text"
  | "announcement_pin";

export interface WizardState {
  flow: FlowType;
  step: WizardStep;
  batchMode?: boolean;
  draft: {
    course?: string;
    title?: string;
    date?: string;
    weekday?: string;
    startTime?: string;
    endTime?: string;
    location?: string;
    instructor?: string;
    description?: string;
    text?: string;
    pinned?: boolean;
  };
  suggestions?: string[];
  updatedAt: number;
}

export interface PendingFileBlob {
  path: string;
  blobSha: string;
}

export type BatchEntry =
  | { kind: "note"; item: NoteItem; blob?: PendingFileBlob }
  | { kind: "class"; item: ClassItem }
  | { kind: "makeup"; item: MakeupItem }
  | { kind: "announcement"; item: AnnouncementItem };

export interface BatchSession {
  active: boolean;
  entries: BatchEntry[];
  updatedAt: number;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

export interface TelegramDocument {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TelegramMedia {
  file_id: string;
  file_name?: string;
  file_size?: number;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: {
    id: number;
    type: string;
  };
  text?: string;
  caption?: string;
  document?: TelegramDocument;
  photo?: TelegramPhotoSize[];
  audio?: TelegramMedia;
  video?: TelegramMedia;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}
