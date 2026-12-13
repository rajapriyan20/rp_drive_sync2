import { LocalFileSnapshot } from '../types/sync';
import { sanitizeRelativePath } from './crypto';

export interface LocalDirectoryScanResult {
  snapshots: LocalFileSnapshot[];
  fileHandles: Map<string, FileSystemFileHandle>;
  mobileFiles?: Map<string, File>;
}

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandle>;
};

type PermissionCapableHandle = FileSystemDirectoryHandle & {
  queryPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (descriptor: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
};

// In-memory store for files selected via mobile <input webkitdirectory / multiple>
// so phone browsers without showDirectoryPicker still process & sync real files strictly on-device.
const mobileSelectionStore = new Map<string, { folderLabel: string; files: File[] }>();

export function registerMobileFolderFiles(
  pairId: string,
  files: File[],
  folderLabel: string
): void {
  mobileSelectionStore.set(pairId, { folderLabel, files });
}

export function getMobileFolderFiles(
  pairId: string
): { folderLabel: string; files: File[] } | undefined {
  return mobileSelectionStore.get(pairId);
}

export function clearMobileFolderFiles(pairId: string): void {
  mobileSelectionStore.delete(pairId);
}

export function clearAllMobileSelections(): void {
  mobileSelectionStore.clear();
}

export function scanMobileSelectedFiles(files: File[]): LocalDirectoryScanResult {
  const snapshots: LocalFileSnapshot[] = [];
  const fileHandles = new Map<string, FileSystemFileHandle>();
  const mobileFiles = new Map<string, File>();

  for (const file of files) {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    // Strip the top-level picked folder prefix if webkitRelativePath includes it (e.g. "Camera/IMG_1.jpg" -> "IMG_1.jpg")
    const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
    const stripped = parts.length > 1 ? parts.slice(1).join('/') : parts[0] || file.name;
    const safeRel = sanitizeRelativePath(stripped);
    if (!safeRel) continue;

    snapshots.push({
      relativePath: safeRel,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
    });
    mobileFiles.set(safeRel, file);
  }

  return { snapshots, fileHandles, mobileFiles };
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
  );
}

export async function pickLocalDirectory(): Promise<FileSystemDirectoryHandle> {
  const w = window as DirectoryPickerWindow;
  if (!w.showDirectoryPicker) {
    throw new Error(
      'Direct folder access is not supported by this browser. Use the mobile folder/file picker instead.'
    );
  }
  return w.showDirectoryPicker({ mode: 'readwrite' });
}

export async function ensureDirectoryPermission(
  handle: FileSystemDirectoryHandle,
  mode: 'read' | 'readwrite' = 'readwrite'
): Promise<boolean> {
  const permHandle = handle as PermissionCapableHandle;
  if (!permHandle.queryPermission || !permHandle.requestPermission) return true;
  const current = await permHandle.queryPermission({ mode });
  if (current === 'granted') return true;
  const requested = await permHandle.requestPermission({ mode });
  return requested === 'granted';
}

export async function scanLocalDirectory(
  dirHandle: FileSystemDirectoryHandle,
  signal?: AbortSignal
): Promise<LocalDirectoryScanResult> {
  const snapshots: LocalFileSnapshot[] = [];
  const fileHandles = new Map<string, FileSystemFileHandle>();

  async function walk(currentDir: FileSystemDirectoryHandle, prefix: string): Promise<void> {
    if (signal?.aborted) throw new DOMException('Scan paused', 'AbortError');
    const iterable = currentDir as unknown as {
      entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    for await (const [name, entry] of iterable.entries()) {
      const relPath = sanitizeRelativePath(prefix ? `${prefix}/${name}` : name);
      if (entry.kind === 'directory') {
        await walk(entry as FileSystemDirectoryHandle, relPath);
      } else {
        const fh = entry as FileSystemFileHandle;
        const file = await fh.getFile();
        snapshots.push({
          relativePath: relPath,
          name: file.name,
          size: file.size,
          lastModified: file.lastModified,
        });
        fileHandles.set(relPath, fh);
      }
    }
  }

  await walk(dirHandle, '');
  return { snapshots, fileHandles };
}

async function resolveParentDirectory(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string,
  createMissing: boolean
): Promise<{ parent: FileSystemDirectoryHandle; fileName: string }> {
  const safePath = sanitizeRelativePath(relativePath);
  const parts = safePath.split('/');
  const fileName = parts.pop();
  if (!fileName) {
    throw new Error(`Invalid relative file path: "${relativePath}"`);
  }
  let current = rootHandle;
  for (const part of parts) {
    if (!part) continue;
    current = await current.getDirectoryHandle(part, { create: createMissing });
  }
  return { parent: current, fileName };
}

export async function openLocalFileWritable(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string,
  resumeOffset = 0
): Promise<FileSystemWritableFileStream> {
  const { parent, fileName } = await resolveParentDirectory(rootHandle, relativePath, true);
  const fileHandle = await parent.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable({
    keepExistingData: resumeOffset > 0,
  });
  if (resumeOffset > 0) {
    await writable.seek(resumeOffset);
  }
  return writable;
}

export async function deleteLocalFile(
  rootHandle: FileSystemDirectoryHandle,
  relativePath: string
): Promise<void> {
  const { parent, fileName } = await resolveParentDirectory(rootHandle, relativePath, false);
  await parent.removeEntry(fileName);
}

/**
 * Triggers a standard browser file download on mobile browsers when direct disk writes
 * via File System Access API are not available.
 */
export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
