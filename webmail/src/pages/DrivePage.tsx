import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowUpDown,
  CheckSquare,
  ChevronRight,
  CircleAlert,
  Clock,
  CloudUpload,
  Copy,
  Download,
  Eye,
  FilePenLine,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  Link2,
  List as ListIcon,
  Mail,
  Menu as MenuIcon,
  Minus,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Star,
  StarOff,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState, Spinner } from '../components/Feedback';
import { useToast } from '../components/Toast';
import type { MenuEntry } from '../components/Menu';
import { DriveSidebar } from '../components/drive/DriveSidebar';
import { DriveItems } from '../components/drive/DriveItems';
import { UploadPanel, type UploadTask } from '../components/drive/UploadPanel';
import { PreviewModal } from '../components/drive/PreviewModal';
import { MoveModal } from '../components/drive/MoveModal';
import { ShareModal } from '../components/drive/ShareModal';
import { StorageModal } from '../components/drive/StorageModal';
import { DocumentEditorModal } from '../components/drive/DocumentEditorModal';
import { CleanupModal } from '../components/drive/CleanupModal';
import { useDebouncedValue } from '../lib/hooks';
import { useRealtime } from '../lib/realtime';
import { ApiError, apiGet, apiPatch, apiPost, uploadDriveFile } from '../lib/api';
import type {
  DriveFolder,
  DriveItem,
  DriveListResponse,
  DriveSort,
  DriveView,
  StorageSummary,
} from '../lib/types';
import { cx, formatBytes, triggerDownload } from '../lib/utils';

type Layout = 'grid' | 'list';

type DriveConfirm = { kind: 'delete'; ids: number[] } | { kind: 'empty-trash' };

const VIEW_COPY: Record<DriveView, { title: string; subtitle: string }> = {
  my: { title: 'My Drive', subtitle: 'All your files and folders, ready to share or attach.' },
  recent: {
    title: 'Recent',
    subtitle: 'Every file you have added or changed lately, newest first.',
  },
  starred: { title: 'Starred', subtitle: 'Your starred files and folders, all in one place.' },
  shared: {
    title: 'Shared',
    subtitle: 'Files with an active public link. Anyone who has the link can view and download.',
  },
  trash: {
    title: 'Trash',
    subtitle: 'Items here still count toward storage. Restore them or delete them forever.',
  },
};

const SORT_ORDER: DriveSort[] = ['name', 'modified', 'size'];
const SORT_LABELS: Record<DriveSort, string> = {
  name: 'Name',
  modified: 'Last modified',
  size: 'Size',
};

const LAYOUT_KEY = 'letz.drive.layout';

function readStoredLayout(): Layout {
  try {
    return window.localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

const EDITABLE_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'csv', 'json', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx',
  'jsx', 'yml', 'yaml', 'log', 'sql', 'sh', 'py', 'java', 'go', 'rs', 'rb', 'php', 'ini', 'conf',
]);

function isEditableDocument(item: DriveItem): boolean {
  if (item.kind !== 'file') return false;
  const mime = (item.mime || '').toLowerCase();
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-yaml'
  ) {
    return true;
  }
  const dot = item.name.lastIndexOf('.');
  const ext = dot > 0 ? item.name.slice(dot + 1).toLowerCase() : '';
  return EDITABLE_EXTENSIONS.has(ext);
}

interface BulkResult {
  ok: boolean;
  affected: number;
  storage: StorageSummary;
}

function DriveSkeleton({ layout }: { layout: Layout }) {
  if (layout === 'grid') {
    return (
      <div className="drive-grid drive-skeleton-grid" aria-hidden="true">
        {Array.from({ length: 8 }).map((_, index) => (
          <div className="drive-card is-skeleton" key={index}>
            <span className="skeleton skeleton-thumb" />
            <span className="skeleton skeleton-line w-70" />
            <span className="skeleton skeleton-line w-40" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="drive-list drive-skeleton-list" aria-hidden="true">
      {Array.from({ length: 7 }).map((_, index) => (
        <div className="drive-skeleton-row" key={index}>
          <span className="skeleton skeleton-file" />
          <span className="skeleton skeleton-line w-40" />
          <span className="skeleton skeleton-line w-20" />
          <span className="skeleton skeleton-line w-20" />
        </div>
      ))}
    </div>
  );
}

export function DrivePage() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // -------------------------------------------------------------------------
  // Location state
  // -------------------------------------------------------------------------

  const [view, setView] = useState<DriveView>('my');
  const [folderId, setFolderId] = useState<number | null>(null);
  const [sort, setSort] = useState<DriveSort>('name');
  const [layout, setLayout] = useState<Layout>(readStoredLayout);
  const [searchInput, setSearchInput] = useState('');
  const [contentSearch, setContentSearch] = useState(false);
  const debouncedSearch = useDebouncedValue(searchInput, 280);
  // Clearing the box takes effect straight away; typing waits for the debounce.
  const search = searchInput.trim() === '' ? '' : debouncedSearch.trim();
  const searching = search.length > 0;

  // -------------------------------------------------------------------------
  // Server data
  // -------------------------------------------------------------------------

  const [data, setData] = useState<DriveListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const listSeq = useRef(0);

  // -------------------------------------------------------------------------
  // UI state
  // -------------------------------------------------------------------------

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [directPreview, setDirectPreview] = useState<DriveItem | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const uploadSeq = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  const [newFolderBusy, setNewFolderBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<DriveItem | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);

  const [moveItems, setMoveItems] = useState<DriveItem[] | null>(null);
  const [shareTarget, setShareTarget] = useState<DriveItem | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [docEditor, setDocEditor] = useState<{ item: DriveItem | null; parentId: number | null } | null>(null);

  const [confirm, setConfirm] = useState<DriveConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // -------------------------------------------------------------------------
  // Data loading
  // -------------------------------------------------------------------------

  const refreshFolders = useCallback(async () => {
    try {
      const result = await apiGet<{ folders: DriveFolder[] }>('/drive/folders');
      setFolders(result.folders);
    } catch {
      /* keep the previous tree on a failed background refresh */
    }
  }, []);

  const fetchList = useCallback(
    async (options: { silent?: boolean } = {}) => {
      const { silent = false } = options;
      const seq = ++listSeq.current;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const params = new URLSearchParams({ view, sort });
        if (view === 'my' && folderId != null && !search) params.set('parentId', String(folderId));
        if (search) {
          params.set('search', search);
          if (contentSearch) params.set('content', '1');
        }
        const result = await apiGet<DriveListResponse>(`/drive/items?${params.toString()}`);
        if (seq !== listSeq.current) return null;
        setData(result);
        setStorage(result.storage);
        setError(null);
        return result;
      } catch (err) {
        if (seq !== listSeq.current) return null;
        if (err instanceof ApiError && err.status === 404 && view === 'my' && folderId != null && !search) {
          // The folder we were browsing is gone — fall back to My Drive root.
          toast('That folder is no longer available.', { tone: 'info' });
          setView('my');
          setFolderId(null);
          return null;
        }
        if (silent) toast(errorMessage(err), { tone: 'error' });
        else setError(errorMessage(err));
        return null;
      } finally {
        if (seq === listSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [view, folderId, sort, search, contentSearch, toast]
  );

  // Debounced realtime/timer refreshes read through this ref so they always
  // target the folder/search the user is looking at now, never a stale one.
  const realtimeTimerRef = useRef<number | null>(null);
  const fetchListRef = useRef(fetchList);
  fetchListRef.current = fetchList;

  // Reset the browsing context whenever the query changes.
  useEffect(() => {
    if (realtimeTimerRef.current != null) {
      window.clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = null;
    }
    setData(null);
    setError(null);
    setSelectedIds(new Set());
    setPreviewId(null);
    void fetchList();
  }, [fetchList]);

  useEffect(() => {
    void refreshFolders();
    void apiGet<{ storage: StorageSummary }>('/drive/storage')
      .then((result) => setStorage(result.storage))
      .catch(() => {
        /* the list response also carries storage */
      });
  }, [refreshFolders]);

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, layout);
    } catch {
      /* private mode — layout is simply not remembered */
    }
  }, [layout]);

  // Open a file or folder from a global-search deep link: /drive?open=<id>.
  const handledOpenRef = useRef<string | null>(null);
  const deepLinkSeq = useRef(0);
  useEffect(() => {
    const openParam = searchParams.get('open');
    if (!openParam) {
      handledOpenRef.current = null;
      return;
    }
    if (handledOpenRef.current === openParam) return;
    handledOpenRef.current = openParam;
    const next = new URLSearchParams(searchParams);
    next.delete('open');
    setSearchParams(next, { replace: true });
    const id = Number(openParam);
    if (!Number.isFinite(id) || id <= 0) return;
    const seq = ++deepLinkSeq.current;
    (async () => {
      try {
        const result = await apiGet<{ item: DriveItem; active: boolean }>(`/drive/items/${id}`);
        if (seq !== deepLinkSeq.current) return;
        const item = result.item;
        if (item.trashedAt || !result.active) {
          setSearchInput('');
          setView('trash');
          setFolderId(null);
          setDirectPreview(null);
          toast('That item is in Trash — restore it to open it.', { tone: 'info' });
          return;
        }
        if (item.kind === 'folder') {
          setDirectPreview(null);
          setSearchInput('');
          setView('my');
          setFolderId(item.id);
          return;
        }
        setDirectPreview(item);
      } catch (err) {
        if (seq === deepLinkSeq.current) toast(errorMessage(err), { tone: 'error' });
      }
    })();
  }, [searchParams, setSearchParams, toast]);

  // Real-time refresh when Drive changes elsewhere (upload, share, cleanup…).
  useEffect(
    () => () => {
      if (realtimeTimerRef.current != null) window.clearTimeout(realtimeTimerRef.current);
    },
    []
  );
  useRealtime('drive:changed', () => {
    if (realtimeTimerRef.current != null) window.clearTimeout(realtimeTimerRef.current);
    realtimeTimerRef.current = window.setTimeout(() => {
      realtimeTimerRef.current = null;
      void refreshFolders();
      void apiGet<{ storage: StorageSummary }>('/drive/storage')
        .then((result) => setStorage(result.storage))
        .catch(() => {
          /* storage refresh is best-effort */
        });
      if (document.querySelector('.modal-backdrop')) return;
      void fetchListRef.current({ silent: true });
    }, 220);
  });

  useEffect(() => {
    document.title = 'Drive · LetzMail';
    return () => {
      document.title = 'LetzMail — Mail & Drive';
    };
  }, []);

  // Keep selection in sync with the visible rows.
  useEffect(() => {
    if (!data) return;
    setSelectedIds((previous) => {
      if (previous.size === 0) return previous;
      const visible = new Set(data.items.map((item) => item.id));
      let changed = false;
      const next = new Set<number>();
      for (const id of previous) {
        if (visible.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : previous;
    });
  }, [data]);

  // Escape closes the mobile sidebar drawer or clears the selection.
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.modal-backdrop')) return;
      if (sidebarOpen) {
        setSidebarOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      setSelectedIds(new Set());
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [sidebarOpen]);

  // -------------------------------------------------------------------------
  // Derived
  // -------------------------------------------------------------------------

  const items = useMemo(() => data?.items ?? [], [data]);
  const breadcrumbs = data?.breadcrumbs ?? [];
  const currentFolderName = breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1].name : null;
  const total = data?.total ?? 0;
  const previewItem =
    directPreview ?? (previewId != null ? items.find((item) => item.id === previewId) ?? null : null);
  const previewItems = directPreview
    ? [directPreview, ...items.filter((item) => item.id !== directPreview.id)]
    : items;

  const selectedItems = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds]
  );
  const selectedCount = selectedItems.length;
  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const someSelected = selectedCount > 0 && !allSelected;
  const allStarredSelected = selectedCount > 0 && selectedItems.every((item) => item.starred);
  const singleSelected = selectedCount === 1 ? selectedItems[0] : null;

  const viewCopy = VIEW_COPY[view];
  const title = view === 'my' ? (searching ? 'Search results' : currentFolderName ?? 'My Drive') : viewCopy.title;
  const subtitle =
    view === 'my'
      ? searching
        ? `Searching ${contentSearch ? 'names and file contents' : 'file names'} in My Drive for “${search}”.`
        : currentFolderName
          ? 'Everything in this folder — upload, drag and drop, or share.'
          : viewCopy.subtitle
      : viewCopy.subtitle;

  const uploadParentId = view === 'my' && !searching ? folderId : null;
  const uploadDestination =
    uploadParentId != null ? currentFolderName ?? 'this folder' : 'My Drive';
  const canDrop = view === 'my' && !searching;

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------

  const selectView = (next: DriveView) => {
    setSidebarOpen(false);
    const sameTarget =
      next === view && (next !== 'my' || folderId === null) && searchInput.trim() === '';
    setSearchInput('');
    if (sameTarget) {
      void fetchList({ silent: true });
      return;
    }
    setView(next);
    setFolderId(null);
  };

  const openFolderFromSidebar = (id: number) => {
    setSidebarOpen(false);
    const sameTarget = view === 'my' && folderId === id && searchInput.trim() === '';
    setSearchInput('');
    if (sameTarget) {
      void fetchList({ silent: true });
      return;
    }
    setView('my');
    setFolderId(id);
  };

  const goRoot = () => {
    const sameTarget = view === 'my' && folderId === null && searchInput.trim() === '';
    setSearchInput('');
    if (sameTarget) {
      void fetchList({ silent: true });
      return;
    }
    setView('my');
    setFolderId(null);
  };

  const openCrumb = (id: number) => {
    const sameTarget = folderId === id && searchInput.trim() === '';
    setSearchInput('');
    if (sameTarget) {
      void fetchList({ silent: true });
      return;
    }
    setFolderId(id);
  };

  const openFolder = (folder: DriveItem) => {
    if (view === 'trash') {
      toast('Restore this folder to open it.', { tone: 'info' });
      return;
    }
    const sameTarget = view === 'my' && folderId === folder.id && searchInput.trim() === '';
    setSearchInput('');
    if (sameTarget) {
      void fetchList({ silent: true });
      return;
    }
    setView('my');
    setFolderId(folder.id);
  };

  const openItem = (item: DriveItem) => {
    if (item.kind === 'folder') {
      openFolder(item);
      return;
    }
    if (view === 'trash') {
      toast('Restore this file to preview it.', { tone: 'info' });
      return;
    }
    setDirectPreview(null);
    setPreviewId(item.id);
  };

  // -------------------------------------------------------------------------
  // Selection
  // -------------------------------------------------------------------------

  const toggleSelect = (id: number) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedIds((previous) => {
      const all = items.length > 0 && items.every((item) => previous.has(item.id));
      if (all) return new Set();
      return new Set(items.map((item) => item.id));
    });
  };

  // -------------------------------------------------------------------------
  // Uploads
  // -------------------------------------------------------------------------

  const handleUploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const targetParent = uploadParentId;
    const uploadedRoot = view !== 'my' || searching;
    const tasks: UploadTask[] = files.map((file) => ({
      id: ++uploadSeq.current,
      name: file.name,
      size: file.size,
      progress: 0,
      status: 'uploading',
    }));
    setUploads((previous) => [...previous.filter((task) => task.status === 'uploading'), ...tasks]);

    let successCount = 0;
    let failureCount = 0;
    let latestStorage: StorageSummary | null = null;

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const task = tasks[index];
      try {
        const result = await uploadDriveFile(file, targetParent, (percent) => {
          setUploads((previous) =>
            previous.map((entry) =>
              entry.id === task.id ? { ...entry, progress: Math.max(0, Math.min(99, percent)) } : entry
            )
          );
        });
        latestStorage = result.storage;
        successCount += 1;
        const storedSize = result.items[0]?.size ?? task.size;
        setUploads((previous) =>
          previous.map((entry) =>
            entry.id === task.id
              ? { ...entry, progress: 100, status: 'done' as const, size: storedSize }
              : entry
          )
        );
      } catch (err) {
        failureCount += 1;
        setUploads((previous) =>
          previous.map((entry) =>
            entry.id === task.id
              ? { ...entry, status: 'error' as const, error: errorMessage(err) }
              : entry
          )
        );
      }
    }

    if (latestStorage) setStorage(latestStorage);
    await refreshFolders();
    await fetchList({ silent: true });

    const where = uploadedRoot ? ' to My Drive' : '';
    if (successCount > 0 && failureCount === 0) {
      toast(
        `${successCount} ${successCount === 1 ? 'file' : 'files'} uploaded${where}.`,
        { tone: 'success' }
      );
    } else if (successCount > 0 && failureCount > 0) {
      toast(
        `${successCount} uploaded${where}, ${failureCount} failed. See the upload panel for details.`,
        { tone: 'warning' }
      );
    } else if (failureCount > 0) {
      toast('Upload failed. See the upload panel for details.', { tone: 'error' });
    }
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void handleUploadFiles(files);
  };

  const openFilePicker = () => fileInputRef.current?.click();

  // -------------------------------------------------------------------------
  // Drag & drop uploads
  // -------------------------------------------------------------------------

  const dragHasFiles = (event: DragEvent<HTMLDivElement>) =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!canDrop || !dragHasFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canDrop || !dragHasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!canDrop || !dragHasFiles(event)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!canDrop) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) void handleUploadFiles(files);
  };

  // -------------------------------------------------------------------------
  // New folder / rename
  // -------------------------------------------------------------------------

  const openNewFolder = () => {
    setNewFolderName('');
    setNewFolderError(null);
    setNewFolderOpen(true);
  };

  const createFolder = async (event: FormEvent) => {
    event.preventDefault();
    const name = newFolderName.trim();
    if (!name) {
      setNewFolderError('Give your folder a name.');
      return;
    }
    if (/[\\/]/.test(name)) {
      setNewFolderError('Folder names can’t contain slashes.');
      return;
    }
    if (newFolderBusy) return;
    setNewFolderBusy(true);
    setNewFolderError(null);
    try {
      const result = await apiPost<{ item: DriveItem; storage: StorageSummary }>('/drive/folders', {
        name,
        parentId: uploadParentId,
      });
      setStorage(result.storage);
      setNewFolderOpen(false);
      setNewFolderName('');
      await refreshFolders();
      if (view !== 'my' || searching) {
        // Make sure the new folder is visible: show My Drive root (and clear any search).
        setSearchInput('');
        if (view !== 'my') {
          setView('my');
          setFolderId(null);
        }
      } else {
        await fetchList({ silent: true });
      }
      toast(`Folder “${result.item.name}” created.`, { tone: 'success' });
    } catch (err) {
      setNewFolderError(errorMessage(err));
    } finally {
      setNewFolderBusy(false);
    }
  };

  const openRename = (item: DriveItem) => {
    setRenameTarget(item);
    setRenameValue(item.name);
    setRenameError(null);
  };

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!renameTarget || renameBusy) return;
    const name = renameValue.trim();
    if (!name) {
      setRenameError('Name can’t be empty.');
      return;
    }
    if (/[\\/]/.test(name)) {
      setRenameError('Names can’t contain slashes.');
      return;
    }
    if (name === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      const result = await apiPatch<{ item: DriveItem; storage: StorageSummary }>(
        `/drive/items/${renameTarget.id}`,
        { name }
      );
      setStorage(result.storage);
      setData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((entry) =>
                entry.id === result.item.id ? result.item : entry
              ),
            }
          : previous
      );
      if (result.item.kind === 'folder') {
        await refreshFolders();
        await fetchList({ silent: true });
      }
      setRenameTarget(null);
      toast(`Renamed to “${result.item.name}”.`, { tone: 'success' });
    } catch (err) {
      setRenameError(errorMessage(err));
    } finally {
      setRenameBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // Star / move / share / trash
  // -------------------------------------------------------------------------

  const toggleStar = async (item: DriveItem) => {
    const next = !item.starred;
    setData((previous) =>
      previous
        ? {
            ...previous,
            items: previous.items.map((entry) =>
              entry.id === item.id ? { ...entry, starred: next } : entry
            ),
          }
        : previous
    );
    try {
      const result = await apiPatch<{ item: DriveItem; storage: StorageSummary }>(
        `/drive/items/${item.id}`,
        { starred: next }
      );
      setData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((entry) =>
                entry.id === item.id ? result.item : entry
              ),
            }
          : previous
      );
      setDirectPreview((previous) => (previous && previous.id === item.id ? result.item : previous));
      setStorage(result.storage);
      if (view === 'starred' && !next) await fetchList({ silent: true });
    } catch (err) {
      setData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((entry) =>
                entry.id === item.id ? { ...entry, starred: !next } : entry
              ),
            }
          : previous
      );
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const setSelectedStar = async (starred: boolean) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', {
        ids,
        action: starred ? 'star' : 'unstar',
      });
      setStorage(result.storage);
      setData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((entry) =>
                ids.includes(entry.id) ? { ...entry, starred } : entry
              ),
            }
          : previous
      );
      setSelectedIds(new Set());
      const count = result.affected || ids.length;
      toast(`${count} ${count === 1 ? 'item' : 'items'} ${starred ? 'starred' : 'unstarred'}.`, {
        tone: 'success',
      });
      if (view === 'starred' && !starred) await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const handleMove = async (parentId: number | null): Promise<boolean> => {
    if (!moveItems || moveItems.length === 0) return false;
    const ids = moveItems.map((item) => item.id);
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', {
        ids,
        action: 'move',
        parentId,
      });
      setStorage(result.storage);
      const count = result.affected || ids.length;
      const destination = parentId == null ? 'My Drive' : folders.find((folder) => folder.id === parentId)?.name ?? 'the folder';
      setMoveItems(null);
      setSelectedIds(new Set());
      if (previewId != null && ids.includes(previewId)) setPreviewId(null);
      await refreshFolders();
      await fetchList({ silent: true });
      toast(`${count} ${count === 1 ? 'item' : 'items'} moved to ${destination}.`, { tone: 'success' });
      return true;
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
      return false;
    }
  };

  const shareChanged = (updated: DriveItem) => {
    setData((previous) =>
      previous
        ? {
            ...previous,
            items: previous.items.map((entry) => (entry.id === updated.id ? updated : entry)),
          }
        : previous
    );
    setDirectPreview((previous) => (previous && previous.id === updated.id ? updated : previous));
    setShareTarget((previous) => (previous && previous.id === updated.id ? updated : previous));
    if (view === 'shared' && !updated.shared) void fetchList({ silent: true });
  };

  const sendViaEmail = (item: DriveItem) => {
    navigate(`/mail?compose=drive&item=${item.id}`);
  };

  const trashItems = async (ids: number[]) => {
    if (ids.length === 0) return;
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', { ids, action: 'trash' });
      setStorage(result.storage);
      setSelectedIds(new Set());
      if (previewId != null && ids.includes(previewId)) setPreviewId(null);
      if (directPreview && ids.includes(directPreview.id)) setDirectPreview(null);
      const count = result.affected || ids.length;
      toast(`${count} ${count === 1 ? 'item' : 'items'} moved to Trash.`, {
        tone: 'success',
        action: {
          label: 'Undo',
          onClick: () => {
            void restoreItems(ids);
          },
        },
      });
      await refreshFolders();
      await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const restoreItems = async (ids: number[]) => {
    if (ids.length === 0) return;
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', { ids, action: 'restore' });
      setStorage(result.storage);
      setSelectedIds(new Set());
      const count = result.affected;
      toast(
        count > 0
          ? `${count} ${count === 1 ? 'item' : 'items'} restored.`
          : 'Nothing needed restoring.',
        { tone: 'success' }
      );
      await refreshFolders();
      await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const deleteForever = async (ids: number[]) => {
    if (ids.length === 0) return;
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', { ids, action: 'delete' });
      setStorage(result.storage);
      setSelectedIds(new Set());
      if (previewId != null && ids.includes(previewId)) setPreviewId(null);
      if (directPreview && ids.includes(directPreview.id)) setDirectPreview(null);
      const count = result.affected || ids.length;
      toast(`${count} ${count === 1 ? 'item' : 'items'} permanently deleted.`, { tone: 'success' });
      await refreshFolders();
      await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const emptyTrash = async () => {
    try {
      const result = await apiPost<{ ok: boolean; removed: number; storage: StorageSummary }>(
        '/drive/trash/empty',
        {}
      );
      setStorage(result.storage);
      setSelectedIds(new Set());
      toast(
        result.removed > 0
          ? `Trash emptied — ${result.removed} ${result.removed === 1 ? 'item' : 'items'} removed.`
          : 'Trash is already empty.',
        { tone: 'success' }
      );
      await refreshFolders();
      await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const confirmConfig = (() => {
    if (!confirm) return null;
    if (confirm.kind === 'empty-trash') {
      return {
        title: 'Empty Trash?',
        message: 'Everything in Trash will be permanently deleted and its storage freed. This can’t be undone.',
        confirmLabel: 'Empty Trash',
        tone: 'danger' as const,
      };
    }
    const count = confirm.ids.length;
    return {
      title: count === 1 ? 'Delete this item forever?' : `Delete ${count} items forever?`,
      message:
        count === 1
          ? 'This can’t be undone. The item and anything inside it will be permanently removed.'
          : 'This can’t be undone. These items and anything inside them will be permanently removed.',
      confirmLabel: count === 1 ? 'Delete forever' : `Delete ${count} forever`,
      tone: 'danger' as const,
    };
  })();

  const handleConfirm = async () => {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'empty-trash') await emptyTrash();
      else await deleteForever(confirm.ids);
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  };

  const duplicateItem = async (item: DriveItem) => {
    try {
      const result = await apiPost<{
        item: DriveItem;
        items: DriveItem[];
        storage: StorageSummary;
      }>(`/drive/items/${item.id}/duplicate`, {});
      setStorage(result.storage);
      toast(`Duplicated as “${result.item.name}”.`, { tone: 'success' });
      await refreshFolders();
      await fetchList({ silent: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const handleCleanupChanged = (nextStorage: StorageSummary) => {
    setStorage(nextStorage);
    void refreshFolders();
    void fetchList({ silent: true });
  };

  const handleDocumentSaved = (saved: DriveItem, nextStorage: StorageSummary) => {
    const wasNew = docEditor?.item == null;
    setStorage(nextStorage);
    setDocEditor(null);
    setDirectPreview((previous) => (previous && previous.id === saved.id ? saved : previous));
    void refreshFolders();
    const needsNavigate = wasNew && (view !== 'my' || searching);
    if (needsNavigate) {
      // Match uploads and new folders: a new document lives in My Drive root.
      setSearchInput('');
      if (view !== 'my') {
        setView('my');
        setFolderId(null);
      }
    } else {
      void fetchList({ silent: true });
    }
  };

  const openDocumentEditor = (item: DriveItem | null) => {
    setDirectPreview(null);
    setPreviewId(null);
    const parentId =
      item != null ? item.parentId : view === 'my' && !searching ? folderId : null;
    setDocEditor({ item, parentId });
  };

  // -------------------------------------------------------------------------
  // Per-item menus
  // -------------------------------------------------------------------------

  const menuItemsFor = (item: DriveItem): MenuEntry[] => {
    if (view === 'trash') {
      return [
        { label: 'Restore', icon: <RotateCcw size={15} />, onClick: () => void restoreItems([item.id]) },
        {
          label: 'Delete forever',
          icon: <Trash2 size={15} />,
          danger: true,
          onClick: () => setConfirm({ kind: 'delete', ids: [item.id] }),
        },
      ];
    }

    const entries: MenuEntry[] = [
      item.kind === 'folder'
        ? { label: 'Open folder', icon: <Folder size={15} />, onClick: () => openFolder(item) }
        : { label: 'Preview', icon: <Eye size={15} />, onClick: () => openItem(item) },
    ];

    if (item.kind === 'file' && isEditableDocument(item)) {
      entries.push({
        label: 'Edit document',
        icon: <FilePenLine size={15} />,
        onClick: () => openDocumentEditor(item),
      });
    }

    entries.push(
      { type: 'divider' },
      { label: 'Rename', icon: <Pencil size={15} />, onClick: () => openRename(item) },
      {
        label: 'Duplicate',
        icon: <Copy size={15} />,
        onClick: () => void duplicateItem(item),
      },
      { label: 'Move to…', icon: <FolderInput size={15} />, onClick: () => setMoveItems([item]) },
      {
        label: item.starred ? 'Remove star' : 'Add star',
        icon: item.starred ? <StarOff size={15} /> : <Star size={15} />,
        onClick: () => void toggleStar(item),
      }
    );

    if (item.kind === 'folder') {
      entries.push({
        label: 'Download as ZIP',
        icon: <Download size={15} />,
        onClick: () => triggerDownload(`/api/drive/items/${item.id}/zip`),
      });
    }

    if (item.kind === 'file') {
      entries.push({
        label: item.shared ? 'Share settings' : 'Share',
        icon: <Link2 size={15} />,
        onClick: () => setShareTarget(item),
      });
      entries.push({
        label: 'Send via email',
        icon: <Mail size={15} />,
        onClick: () => sendViaEmail(item),
      });
      entries.push({
        label: 'Download',
        icon: <Download size={15} />,
        onClick: () => triggerDownload(`/api/drive/items/${item.id}/content?download=1`),
      });
    }

    entries.push({ type: 'divider' });
    entries.push({
      label: 'Move to trash',
      icon: <Trash2 size={15} />,
      danger: true,
      onClick: () => void trashItems([item.id]),
    });
    return entries;
  };

  // -------------------------------------------------------------------------
  // Empty state
  // -------------------------------------------------------------------------

  const renderEmpty = () => {
    if (searching) {
      return (
        <EmptyState
          icon={<Search size={26} />}
          title="No files match your search"
          description={`Nothing in ${view === 'my' ? 'My Drive' : viewCopy.title} matches “${search}”. Try a shorter word or check the spelling.`}
        >
          <button type="button" className="btn btn-ghost" onClick={() => setSearchInput('')}>
            Clear search
          </button>
        </EmptyState>
      );
    }

    const actions = (
      <>
        <button type="button" className="btn btn-primary" onClick={openFilePicker}>
          <Upload size={16} />
          Upload files
        </button>
        <button type="button" className="btn btn-ghost" onClick={openNewFolder}>
          <FolderPlus size={16} />
          New folder
        </button>
      </>
    );

    switch (view) {
      case 'my':
        return currentFolderName ? (
          <EmptyState
            icon={<Folder size={26} />}
            title={`“${currentFolderName}” is empty`}
            description="Upload files, create a subfolder, or drop files here to fill it up."
          >
            {actions}
          </EmptyState>
        ) : (
          <EmptyState
            icon={<HardDrive size={26} />}
            title="My Drive is empty"
            description="Upload your first file, create a folder, or drag and drop files anywhere on this page."
          >
            {actions}
          </EmptyState>
        );
      case 'recent':
        return (
          <EmptyState
            icon={<Clock size={26} />}
            title="Nothing here yet"
            description="Files you upload or change will show up here, newest first."
          >
            <button type="button" className="btn btn-primary" onClick={openFilePicker}>
              <Upload size={16} />
              Upload files
            </button>
          </EmptyState>
        );
      case 'starred':
        return (
          <EmptyState
            icon={<Star size={26} />}
            title="No starred items"
            description="Star the files and folders you want to keep close — they’ll collect here."
          />
        );
      case 'shared':
        return (
          <EmptyState
            icon={<Link2 size={26} />}
            title="Nothing shared yet"
            description="Open a file’s menu and choose Share to create a public link. Files with a link will show up here."
          />
        );
      default:
        return (
          <EmptyState
            icon={<Trash2 size={26} />}
            title="Trash is empty"
            description="Items you delete wait here until you restore them or remove them for good."
          />
        );
    }
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const showContent = !loading && !error;
  const showSkeleton = loading || (refreshing && !data);

  return (
    <div
      className="drive-page"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <DriveSidebar
        view={view}
        folderId={folderId}
        folders={folders}
        storage={storage}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelectView={selectView}
        onOpenFolder={openFolderFromSidebar}
        onManageStorage={() => setStorageOpen(true)}
      />

      {sidebarOpen && <div className="sidebar-scrim" onMouseDown={() => setSidebarOpen(false)} />}

      <section className="drive-main" aria-label="LetzMail Drive">
        <header className="drive-header">
          <div className="drive-head-row">
            <button
              type="button"
              className="icon-btn mobile-only drive-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open Drive navigation"
            >
              <MenuIcon size={19} />
            </button>

            <div className="drive-heading">
              <div className="drive-title-line">
                <h1 className="drive-title">{title}</h1>
                <span className="drive-count">
                  {loading ? '…' : `${total} ${total === 1 ? 'item' : 'items'}`}
                </span>
                {refreshing && !loading && <Spinner size={13} className="inline-spinner" />}
              </div>
              <p className="drive-sub">{subtitle}</p>
            </div>

            <div className="drive-tools">
              <div className="search-field drive-search">
                <Search size={16} />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder={
                    contentSearch
                      ? `Search names & contents in ${view === 'my' ? 'My Drive' : viewCopy.title}`
                      : `Search ${view === 'my' ? 'My Drive' : viewCopy.title}`
                  }
                  aria-label="Search files and folders"
                  spellCheck={false}
                />
                {searchInput && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setSearchInput('')}
                    aria-label="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className={cx('content-search-toggle', contentSearch && 'is-active')}
                onClick={() => setContentSearch((value) => !value)}
                aria-pressed={contentSearch}
                title={
                  contentSearch
                    ? 'Searching inside text files too — click for names only'
                    : 'Also search inside text files'
                }
              >
                <FileText size={15} />
                <span>Contents</span>
              </button>

              <button
                type="button"
                className={cx('icon-btn drive-refresh', refreshing && 'is-spinning')}
                onClick={() => void fetchList({ silent: true })}
                disabled={loading || refreshing}
                title="Refresh"
                aria-label="Refresh files"
              >
                <RefreshCw size={17} />
              </button>

              <label className="drive-sort" title="Sort by">
                <ArrowUpDown size={15} aria-hidden="true" />
                <select
                  value={sort}
                  onChange={(event) => setSort(event.target.value as DriveSort)}
                  aria-label="Sort items"
                >
                  {SORT_ORDER.map((value) => (
                    <option key={value} value={value}>
                      {SORT_LABELS[value]}
                    </option>
                  ))}
                </select>
              </label>

              <div className="view-toggle" role="group" aria-label="Layout">
                <button
                  type="button"
                  className={cx(layout === 'grid' && 'is-active')}
                  onClick={() => setLayout('grid')}
                  aria-pressed={layout === 'grid'}
                  aria-label="Grid view"
                  title="Grid view"
                >
                  <LayoutGrid size={17} />
                </button>
                <button
                  type="button"
                  className={cx(layout === 'list' && 'is-active')}
                  onClick={() => setLayout('list')}
                  aria-pressed={layout === 'list'}
                  aria-label="List view"
                  title="List view"
                >
                  <ListIcon size={18} />
                </button>
              </div>

              <button
                type="button"
                className="btn btn-ghost drive-cleanup"
                onClick={() => setCleanupOpen(true)}
                title="Find duplicates, large and old files to free up space"
              >
                <Sparkles size={16} />
                <span>Clean up</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost drive-new-folder"
                onClick={openNewFolder}
                title="Create a new folder"
              >
                <FolderPlus size={16} />
                <span>New folder</span>
              </button>

              <button
                type="button"
                className="btn btn-ghost drive-new-doc"
                onClick={() => openDocumentEditor(null)}
                title="Create a new document"
              >
                <FilePenLine size={16} />
                <span>New document</span>
              </button>

              <button
                type="button"
                className="btn btn-primary drive-upload"
                onClick={openFilePicker}
                title="Upload files"
              >
                <Upload size={16} />
                <span>Upload</span>
              </button>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={handleFileInput}
                aria-hidden="true"
                tabIndex={-1}
              />
            </div>
          </div>

          {view === 'my' && (
            <nav className="drive-crumbs" aria-label="Breadcrumb">
              <button
                type="button"
                className={cx('crumb-btn', folderId == null && !searching && 'is-current')}
                onClick={goRoot}
                aria-current={folderId == null && !searching ? 'page' : undefined}
              >
                <HardDrive size={14} />
                My Drive
              </button>
              {searching ? (
                <span className="crumb-wrap">
                  <ChevronRight size={14} />
                  <span className="crumb-current">Search results</span>
                </span>
              ) : (
                breadcrumbs.map((crumb, index) => {
                  const last = index === breadcrumbs.length - 1;
                  return (
                    <span key={crumb.id} className="crumb-wrap">
                      <ChevronRight size={14} />
                      <button
                        type="button"
                        className={cx('crumb-btn', last && 'is-current')}
                        onClick={() => openCrumb(crumb.id)}
                        aria-current={last ? 'page' : undefined}
                      >
                        {crumb.name}
                      </button>
                    </span>
                  );
                })
              )}
            </nav>
          )}
        </header>

        <div className="drive-scroll">
          {showContent && selectedCount > 0 && (
            <div className="drive-bulk-bar" role="toolbar" aria-label="Actions for selected items">
              <button
                type="button"
                role="checkbox"
                aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
                aria-label={allSelected ? 'Clear selection' : 'Select all loaded items'}
                className={cx('check-btn', allSelected && 'is-checked', someSelected && 'is-mixed')}
                onClick={toggleSelectAll}
              >
                {allSelected ? (
                  <CheckSquare size={18} />
                ) : someSelected ? (
                  <Minus size={18} />
                ) : (
                  <Square size={18} />
                )}
              </button>
              <span className="bulk-count">{selectedCount} selected</span>

              <div className="bulk-actions drive-bulk-actions">
                {view === 'trash' ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void restoreItems(Array.from(selectedIds))}
                    >
                      <RotateCcw size={15} />
                      Restore
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger-text"
                      onClick={() => setConfirm({ kind: 'delete', ids: Array.from(selectedIds) })}
                    >
                      <Trash2 size={15} />
                      Delete forever
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void setSelectedStar(!allStarredSelected)}
                    >
                      {allStarredSelected ? <StarOff size={15} /> : <Star size={15} />}
                      {allStarredSelected ? 'Unstar' : 'Star'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setMoveItems(selectedItems)}
                    >
                      <FolderInput size={15} />
                      Move
                    </button>
                    {singleSelected && singleSelected.kind === 'file' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setShareTarget(singleSelected)}
                        >
                          <Link2 size={15} />
                          {singleSelected.shared ? 'Share settings' : 'Share'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() =>
                            triggerDownload(
                              `/api/drive/items/${singleSelected.id}/content?download=1`
                            )
                          }
                        >
                          <Download size={15} />
                          Download
                        </button>
                      </>
                    )}
                    {singleSelected && singleSelected.kind === 'folder' && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() =>
                          triggerDownload(`/api/drive/items/${singleSelected.id}/zip`)
                        }
                      >
                        <Download size={15} />
                        Download ZIP
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger-text"
                      onClick={() => void trashItems(Array.from(selectedIds))}
                    >
                      <Trash2 size={15} />
                      Trash
                    </button>
                  </>
                )}
              </div>

              <button
                type="button"
                className="icon-btn icon-btn-sm drive-bulk-close"
                onClick={() => setSelectedIds(new Set())}
                aria-label="Clear selection"
                title="Clear selection"
              >
                <X size={16} />
              </button>
            </div>
          )}

          {showContent && view === 'trash' && items.length > 0 && (
            <div className="drive-trash-note">
              <div className="drive-trash-note-text">
                <strong>Items in Trash</strong>
                <span>They still count toward your storage until you delete them forever.</span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-danger-text"
                onClick={() => setConfirm({ kind: 'empty-trash' })}
              >
                <Trash2 size={15} />
                Empty Trash
              </button>
            </div>
          )}

          {showSkeleton && <DriveSkeleton layout={layout} />}

          {!loading && error && (
            <EmptyState
              icon={<CircleAlert size={26} />}
              title="Couldn't load your Drive"
              description={error}
            >
              <button type="button" className="btn btn-primary" onClick={() => void fetchList()}>
                <RefreshCw size={15} />
                Try again
              </button>
            </EmptyState>
          )}

          {showContent && items.length === 0 && renderEmpty()}

          {showContent && items.length > 0 && (
            <>
              <DriveItems
                items={items}
                layout={layout}
                selectedIds={selectedIds}
                showStar={view !== 'trash'}
                onToggleSelect={toggleSelect}
                onToggleSelectAll={toggleSelectAll}
                onOpen={openItem}
                onToggleStar={(item) => void toggleStar(item)}
                menuItemsFor={menuItemsFor}
              />
              <div className="drive-foot">
                <span>
                  Showing {items.length} of {total} {total === 1 ? 'item' : 'items'}
                </span>
                {storage && (
                  <span>
                    {formatBytes(storage.used)} of {formatBytes(storage.quota)} used
                  </span>
                )}
              </div>
            </>
          )}

          {canDrop && (
            <p className="drive-drop-hint">
              <CloudUpload size={14} />
              Drag and drop files here to upload them to {uploadDestination}.
            </p>
          )}
        </div>

        {dragOver && canDrop && (
          <div className="drive-drop-overlay" aria-hidden="true">
            <div className="drive-drop-card">
              <span className="drive-drop-icon">
                <CloudUpload size={34} />
              </span>
              <h2>Drop to upload</h2>
              <p>Files will be added to {uploadDestination}.</p>
            </div>
          </div>
        )}
      </section>

      <UploadPanel
        uploads={uploads}
        onDismiss={() => {
          if (uploads.every((task) => task.status !== 'uploading')) setUploads([]);
        }}
      />

      {previewItem && (
        <PreviewModal
          key={previewItem.id}
          item={previewItem}
          items={previewItems}
          onClose={() => {
            setPreviewId(null);
            setDirectPreview(null);
          }}
          onNavigate={(item) => {
            if (directPreview && item.id === directPreview.id) return;
            setDirectPreview(null);
            setPreviewId(item.id);
          }}
          onStar={(item) => void toggleStar(item)}
          onShare={(item) => setShareTarget(item)}
        />
      )}

      {moveItems && (
        <MoveModal
          open
          items={moveItems}
          folders={folders}
          onClose={() => setMoveItems(null)}
          onMove={handleMove}
        />
      )}

      {shareTarget && (
        <ShareModal
          open
          item={shareTarget}
          onClose={() => setShareTarget(null)}
          onItemChange={shareChanged}
          onSendEmail={sendViaEmail}
        />
      )}

      <StorageModal
        open={storageOpen}
        storage={storage}
        onClose={() => setStorageOpen(false)}
        onStorage={setStorage}
        onEmptyTrash={() => {
          setStorageOpen(false);
          setConfirm({ kind: 'empty-trash' });
        }}
      />

      {/* New folder dialog */}
      <Modal
        open={newFolderOpen}
        onClose={() => {
          if (!newFolderBusy) setNewFolderOpen(false);
        }}
        size="sm"
        dismissible={!newFolderBusy}
        labelledBy="drive-new-folder-title"
      >
        <form className="dialog-form" onSubmit={createFolder}>
          <div className="dialog-head">
            <span className="dialog-icon">
              <FolderPlus size={19} />
            </span>
            <div>
              <h2 id="drive-new-folder-title">New folder</h2>
              <p>
                It will be created in <strong>{uploadDestination}</strong>.
              </p>
            </div>
          </div>
          <label className="field">
            <span className="field-label">Folder name</span>
            <span className="field-control">
              <input
                type="text"
                value={newFolderName}
                onChange={(event) => {
                  setNewFolderName(event.target.value);
                  setNewFolderError(null);
                }}
                placeholder="e.g. Invoices, Photos, Contracts"
                maxLength={180}
                disabled={newFolderBusy}
                data-autofocus
              />
            </span>
          </label>
          {newFolderError && (
            <div className="form-error" role="alert">
              {newFolderError}
            </div>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setNewFolderOpen(false)}
              disabled={newFolderBusy}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={newFolderBusy}>
              {newFolderBusy && <Spinner size={14} />}
              Create folder
            </button>
          </div>
        </form>
      </Modal>

      {/* Rename dialog */}
      <Modal
        open={renameTarget != null}
        onClose={() => {
          if (!renameBusy) setRenameTarget(null);
        }}
        size="sm"
        dismissible={!renameBusy}
        labelledBy="drive-rename-title"
      >
        <form className="dialog-form" onSubmit={submitRename}>
          <div className="dialog-head">
            <span className="dialog-icon">
              <Pencil size={18} />
            </span>
            <div>
              <h2 id="drive-rename-title">
                Rename {renameTarget?.kind === 'folder' ? 'folder' : 'file'}
              </h2>
              <p>Choose a clear name you will recognise later.</p>
            </div>
          </div>
          <label className="field">
            <span className="field-label">Name</span>
            <span className="field-control">
              <input
                type="text"
                value={renameValue}
                onChange={(event) => {
                  setRenameValue(event.target.value);
                  setRenameError(null);
                }}
                placeholder="File name"
                maxLength={180}
                disabled={renameBusy}
                data-autofocus
                onFocus={(event) => {
                  // Select just the base name so the extension is easy to keep.
                  const dot = event.currentTarget.value.lastIndexOf('.');
                  if (dot > 0 && renameTarget?.kind === 'file') event.currentTarget.setSelectionRange(0, dot);
                  else event.currentTarget.select();
                }}
              />
            </span>
          </label>
          {renameError && (
            <div className="form-error" role="alert">
              {renameError}
            </div>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRenameTarget(null)}
              disabled={renameBusy}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={renameBusy}>
              {renameBusy && <Spinner size={14} />}
              Save name
            </button>
          </div>
        </form>
      </Modal>

      {cleanupOpen && (
        <CleanupModal
          open
          onClose={() => setCleanupOpen(false)}
          onChanged={handleCleanupChanged}
        />
      )}

      {docEditor && (
        <DocumentEditorModal
          open
          item={docEditor.item}
          parentId={docEditor.parentId}
          onClose={() => setDocEditor(null)}
          onSaved={handleDocumentSaved}
        />
      )}

      <ConfirmDialog
        open={confirmConfig != null}
        title={confirmConfig?.title ?? ''}
        message={confirmConfig?.message}
        confirmLabel={confirmConfig?.confirmLabel}
        tone={confirmConfig?.tone}
        busy={confirmBusy}
        onConfirm={() => void handleConfirm()}
        onCancel={() => {
          if (!confirmBusy) setConfirm(null);
        }}
      />
    </div>
  );
}
