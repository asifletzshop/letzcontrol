import type { LucideIcon } from 'lucide-react';
import {
  File,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Music,
} from 'lucide-react';
import { cx, fileExtension } from '../lib/utils';
import type { DriveCategory } from '../lib/types';

export type FileTone = 'folder' | 'pdf' | 'doc' | 'sheet' | 'slides' | 'image' | 'media' | 'code' | 'archive' | 'text' | 'other';

export interface FileVisual {
  Icon: LucideIcon;
  tone: FileTone;
  label: string;
}

const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'log', 'rst', 'rtf']);
const CODE_EXT = new Set(['json', 'html', 'htm', 'xml', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'yml', 'yaml', 'sh', 'py', 'sql']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico', 'heic']);
const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac']);
const SHEET_EXT = new Set(['csv', 'xls', 'xlsx', 'ods', 'tsv']);
const SLIDES_EXT = new Set(['ppt', 'pptx', 'odp', 'key']);
const DOC_EXT = new Set(['doc', 'docx', 'odt', 'pages']);

export function fileVisual(
  name: string,
  mime = '',
  kind: 'folder' | 'file' = 'file',
  category?: DriveCategory
): FileVisual {
  if (kind === 'folder') {
    return { Icon: Folder, tone: 'folder', label: 'Folder' };
  }
  const ext = fileExtension(name);
  const lowerMime = (mime || '').toLowerCase();
  if (ext === 'pdf' || lowerMime === 'application/pdf') return { Icon: FileText, tone: 'pdf', label: 'PDF' };
  if (SHEET_EXT.has(ext) || lowerMime.includes('spreadsheet') || lowerMime.includes('csv')) {
    return { Icon: FileSpreadsheet, tone: 'sheet', label: ext ? ext.toUpperCase() : 'Sheet' };
  }
  if (SLIDES_EXT.has(ext) || lowerMime.includes('presentation')) {
    return { Icon: FileText, tone: 'slides', label: ext ? ext.toUpperCase() : 'Slides' };
  }
  if (DOC_EXT.has(ext) || lowerMime.includes('word')) return { Icon: FileText, tone: 'doc', label: ext ? ext.toUpperCase() : 'Doc' };
  if (IMAGE_EXT.has(ext) || lowerMime.startsWith('image/')) return { Icon: ImageIcon, tone: 'image', label: ext ? ext.toUpperCase() : 'Image' };
  if (VIDEO_EXT.has(ext) || lowerMime.startsWith('video/')) return { Icon: Film, tone: 'media', label: ext ? ext.toUpperCase() : 'Video' };
  if (AUDIO_EXT.has(ext) || lowerMime.startsWith('audio/')) return { Icon: Music, tone: 'media', label: ext ? ext.toUpperCase() : 'Audio' };
  if (CODE_EXT.has(ext) || lowerMime.includes('json') || lowerMime.includes('xml') || lowerMime.includes('javascript')) {
    return { Icon: FileCode2, tone: 'code', label: ext ? ext.toUpperCase() : 'Code' };
  }
  if (ARCHIVE_EXT.has(ext)) return { Icon: FileArchive, tone: 'archive', label: ext ? ext.toUpperCase() : 'Archive' };
  if (TEXT_EXT.has(ext) || lowerMime.startsWith('text/')) return { Icon: FileText, tone: 'text', label: ext ? ext.toUpperCase() : 'Text' };
  if (category === 'images') return { Icon: ImageIcon, tone: 'image', label: 'Image' };
  if (category === 'media') return { Icon: Film, tone: 'media', label: 'Media' };
  if (category === 'documents') return { Icon: FileText, tone: 'doc', label: ext ? ext.toUpperCase() : 'Doc' };
  return { Icon: File, tone: 'other', label: ext ? ext.toUpperCase() : 'File' };
}

export function FileGlyph({
  name,
  mime,
  kind = 'file',
  category,
  size = 'md',
  className,
}: {
  name: string;
  mime?: string;
  kind?: 'folder' | 'file';
  category?: DriveCategory;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const { Icon, tone } = fileVisual(name, mime, kind, category);
  return (
    <span className={cx('file-glyph', `tone-${tone}`, `glyph-${size}`, className)} aria-hidden="true">
      <Icon strokeWidth={1.9} />
    </span>
  );
}
