import type { Attachment } from '../../lib/types';

export type MailFilter = 'all' | 'unread' | 'starred' | 'attachments';

export type BulkAction =
  | 'read'
  | 'unread'
  | 'star'
  | 'unstar'
  | 'trash'
  | 'archive'
  | 'restore'
  | 'delete'
  | 'move';

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'draft';

export interface ComposeSeed {
  mode: ComposeMode;
  draftId?: number | null;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  html?: string;
  attachments?: Attachment[];
}

export const FILTER_LABELS: Record<MailFilter, string> = {
  all: 'All mail',
  unread: 'Unread',
  starred: 'Starred',
  attachments: 'With attachments',
};
