export type UserRole = 'admin' | 'member';

export interface User {
  id: number;
  name: string;
  email: string;
  avatarColor: string;
  role: UserRole;
  /** The domain this user administers (admin@<domain>), or null. The scoped
   *  domain panel; workspace admins ignore it and get the full panel. */
  domainAdmin?: string | null;
  /** False when this address's domain has Drive turned off by its
   *  administrator - the server refuses /api/drive too. */
  driveAllowed?: boolean;
  /** Superadmin: a session handed over by the control panel's admin link.
   *  Never set by a login - the control panel admin is the only superadmin,
   *  and they see the admin section only. */
  superadmin?: boolean;
  /** The control panel's origin - the superadmin view frames it full-screen. */
  panelOrigin?: string | null;
}

export type MailMode = 'demo' | 'smtp';

export interface MailSettings {
  signatureHtml: string;
  autoReplyEnabled: boolean;
  autoReplySubject: string;
  autoReplyBody: string;
  undoSeconds: number;
}

export interface WorkspaceInfo {
  name: string;
  allowedDomains: string[];
  allowRegistration: boolean;
}

export interface SessionPayload {
  user: User;
  mailMode: MailMode;
  quotaBytes: number;
  settings: MailSettings;
  workspace: WorkspaceInfo;
}

export interface MessageLabel {
  id: number;
  name: string;
  color: string;
}

export interface Label extends MessageLabel {
  createdAt?: string;
  messageCount?: number;
}

export interface Contact {
  id: number;
  name: string;
  email: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContactSuggestion {
  id: number | null;
  name: string;
  email: string;
  recent?: boolean;
}

export interface MailAccount {
  id: number;
  protocol: 'imap' | 'pop3';
  host: string;
  port: number;
  secure: boolean;
  username: string;
  email: string;
  displayName: string;
  lastUid: number;
  lastSyncAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface MailSyncResult {
  ok: boolean;
  added: number;
  error?: string;
  durationMs: number;
}

export interface EmailAddress {
  name: string;
  email: string;
  invalid?: boolean;
}

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'spam' | 'trash' | 'custom' | 'starred';

export interface MailFolder {
  id: number;
  key: string;
  name: string;
  role: Exclude<FolderRole, 'starred'>;
  total: number;
  unread: number;
}

export interface FoldersResponse {
  folders: MailFolder[];
  starredCount: number;
  unreadTotal: number;
  mailMode: MailMode;
}

export interface Attachment {
  id: number;
  name: string;
  mime: string;
  size: number;
  source?: 'drive' | 'upload';
  driveItemId?: number | null;
}

export interface MessageSummary {
  id: number;
  folderId: number;
  from: EmailAddress;
  to: EmailAddress[];
  subject: string;
  preview: string;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  labels?: MessageLabel[];
  scheduledAt?: string | null;
  isAutoReply?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MessageFull extends MessageSummary {
  cc: EmailAddress[];
  bcc: EmailAddress[];
  bodyHtml: string;
  bodyText: string;
  folder: { id: number; name: string; role: Exclude<FolderRole, 'starred'> };
  attachments: Attachment[];
}

export interface MessagesResponse {
  items: MessageSummary[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface MessageResponse {
  message: MessageFull;
  wasUnread?: boolean;
}

export interface SendResponse {
  ok: true;
  messageId: number;
  deliveredLocal: number;
  warning: string | null;
  mailMode: MailMode;
  scheduled?: boolean;
  undoSeconds?: number;
  sendAt?: string;
  message?: MessageFull;
}

export interface ScheduledResponse {
  items: MessageSummary[];
}

export interface GlobalSearchResponse {
  query: string;
  mail: {
    id: number;
    subject: string;
    preview: string;
    from: EmailAddress;
    folderName: string;
    folderRole: string;
    createdAt: string;
  }[];
  drive: {
    id: number;
    name: string;
    kind: 'file' | 'folder';
    mime: string;
    size: number;
    parentId: number | null;
    updatedAt: string;
    matchSnippet: string | null;
  }[];
  contacts: { id: number; name: string; email: string }[];
  labels: { id: number; name: string; color: string }[];
}

export type DriveView = 'my' | 'recent' | 'starred' | 'shared' | 'trash';
export type DriveSort = 'name' | 'modified' | 'size';
export type DriveCategory = 'folder' | 'images' | 'documents' | 'media' | 'other';

export interface DriveItem {
  id: number;
  name: string;
  kind: 'folder' | 'file';
  mime: string;
  size: number;
  parentId: number | null;
  starred: boolean;
  trashedAt: string | null;
  shared: boolean;
  shareToken: string | null;
  shareExpiresAt?: string | null;
  /** The link needs a password before it will show or send the file. */
  shareProtected?: boolean;
  shareDownloads?: number;
  /** null (or absent) means the link may be downloaded any number of times. */
  shareMaxDownloads?: number | null;
  category: DriveCategory;
  matchSnippet?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorageSummary {
  used: number;
  quota: number;
  trash: number;
  categories: {
    images: number;
    documents: number;
    media: number;
    other: number;
  };
}

export interface DriveListResponse {
  items: DriveItem[];
  view: DriveView;
  sort: DriveSort;
  folder: { id: number; name: string } | null;
  breadcrumbs: { id: number; name: string }[];
  total: number;
  storage: StorageSummary;
}

export interface DriveFolder {
  id: number;
  name: string;
  parentId: number | null;
}

// ---------------------------------------------------------------------------
// Admin panel
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: number;
  name: string;
  email: string;
  avatarColor: string;
  role: UserRole;
  disabledAt: string | null;
  quotaBytes: number | null;
  effectiveQuota: number;
  lastLoginAt: string | null;
  createdAt: string;
  messageCount: number;
  unreadCount: number;
  driveUsed: number;
  driveFiles: number;
  sharedCount: number;
}

export interface AdminUserCounts {
  total: number;
  active: number;
  suspended: number;
  admins: number;
}

export interface AdminUsersResponse {
  users: AdminUser[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  counts: AdminUserCounts;
  defaultQuota: number;
  /** Every domain the control panel manages, for the domain filter. */
  domains: string[];
}

export interface AuditEntry {
  id: number;
  actorId: number | null;
  actorName: string;
  actorEmail: string;
  action: string;
  target: string;
  detail: string;
  createdAt: string;
}

export interface AuditResponse {
  items: AuditEntry[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface AdminShare {
  id: number;
  name: string;
  mime: string;
  size: number;
  category: DriveCategory;
  token: string;
  path: string;
  owner: {
    id: number;
    name: string;
    email: string;
    avatarColor: string;
  };
  createdAt: string;
  updatedAt: string;
  expiresAt?: string | null;
}

export interface AdminSharesResponse {
  items: AdminShare[];
  total: number;
}

export interface AdminOverview {
  stats: {
    users: AdminUserCounts;
    messages: { total: number; unread: number; recent: number };
    drive: {
      used: number;
      files: number;
      folders: number;
      trashed: number;
      shared: number;
      quotaTotal: number;
    };
  };
  storageByUser: {
    id: number;
    name: string;
    email: string;
    avatarColor: string;
    role: UserRole;
    used: number;
    quota: number;
    files: number;
    shared: number;
  }[];
  recentUsers: {
    id: number;
    name: string;
    email: string;
    avatarColor: string;
    role: UserRole;
    createdAt: string;
    disabledAt: string | null;
    lastLoginAt: string | null;
  }[];
  recentActivity: AuditEntry[];
  system: {
    mailMode: MailMode;
    quotaDefault: number;
    maxUpload: number;
    dbSize: number;
    uptimeSeconds: number;
    node: string;
    env: string;
    appVersion: string;
    serverTime: string;
  };
  generatedAt: string;
}

export interface PublicShareInfo {
  /* True when the link is password-protected and has not been opened yet:
   * the server then sends ONLY this and `downloadsLeft`, so the file's name,
   * size and owner - the things the password exists to protect - stay off
   * the wire. Callers must check it before touching the file fields, which
   * are therefore still typed as present. */
  needsPassword?: boolean;
  downloadsLeft?: number | null;
  name: string;
  mime: string;
  size: number;
  category: DriveCategory;
  createdAt: string;
  updatedAt: string;
  ownerName: string;
  expiresAt?: string | null;
}

export interface DriveCleanupDuplicate {
  key: string;
  name: string;
  size: number;
  wasted: number;
  keepId: number;
  items: DriveItem[];
}

export interface DriveCleanupResponse {
  duplicates: DriveCleanupDuplicate[];
  large: DriveItem[];
  old: DriveItem[];
  emptyFolders: DriveItem[];
  trash: { count: number; size: number };
  storage: StorageSummary;
}

export interface WorkspaceAdminSettings {
  workspaceName: string;
  defaultQuotaBytes: number | null;
  allowedDomains: string[];
  allowRegistration: boolean;
  undoSeconds: number;
  securityNotifications: boolean;
}

export interface AdminWorkspaceResponse {
  settings: WorkspaceAdminSettings;
  effectiveDefaultQuota: number;
  systemDefaultQuota: number;
  userCount: number;
  domainCounts: { domain: string; c: number }[];
}

export interface AdminSecurityResponse {
  summary: {
    activeSessions: number;
    activeUsers: number;
    failedLogins24h: number;
    suspendedUsers: number;
    expiringShares: number;
    mailAccounts: number;
    labelsCount: number;
    generatedAt: string;
  };
  activeSessions: {
    userId: number;
    name: string;
    email: string;
    avatarColor: string;
    role: UserRole;
    sessions: number;
    latestCreatedAt: string;
    expiresAt: string;
  }[];
  recentLogins: AuditEntry[];
  adminActions: AuditEntry[];
  suspended: { id: number; name: string; email: string; role: UserRole; disabledAt: string }[];
  expiringShares: {
    id: number;
    name: string;
    token: string;
    path: string;
    expiresAt: string;
    ownerName: string;
    ownerEmail: string;
  }[];
}
