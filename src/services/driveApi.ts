import {
  computeBackoffDelayMs,
  computeNextChunkSlice,
  parseDriveResumeRange,
} from '../engine/chunking';
import { RemoteFileSnapshot } from '../types/sync';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DriveAboutInfo {
  displayName: string;
  email: string;
  photoLink?: string;
  storageUsedBytes: number;
  storageQuotaBytes: number;
}

export interface DriveFolderItem {
  id: string;
  name: string;
  modifiedTime?: string;
}

export class DriveAuthExpiredError extends Error {
  readonly status = 401;
  constructor(message = 'Google Drive session expired (401). Refresh your session to resume.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

export function isDriveAuthExpiredError(err: unknown): err is DriveAuthExpiredError {
  if (!err) return false;
  if (err instanceof DriveAuthExpiredError) return true;
  if (typeof err === 'object' && err !== null) {
    if ('name' in err && (err as { name?: unknown }).name === 'DriveAuthExpiredError') {
      return true;
    }
    if ('status' in err && Number((err as { status?: unknown }).status) === 401) {
      return true;
    }
    if ('message' in err && /\(401\)|HTTP 401/.test(String((err as { message?: unknown }).message))) {
      return true;
    }
  }
  return false;
}

async function isRetryableDriveError(res: Response): Promise<boolean> {
  if (res.status === 408 || res.status === 429 || (res.status >= 500 && res.status < 600)) {
    return true;
  }
  if (res.status === 403) {
    try {
      const text = await res.clone().text();
      if (/rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(text)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 5
): Promise<Response> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, init);
      if (await isRetryableDriveError(res)) {
        if (attempt >= maxAttempts - 1) return res;
        const delay = computeBackoffDelayMs(attempt);
        await new Promise((r) => setTimeout(r, delay));
        attempt++;
        continue;
      }
      return res;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || attempt >= maxAttempts - 1) {
        throw err;
      }
      const delay = computeBackoffDelayMs(attempt);
      await new Promise((r) => setTimeout(r, delay));
      attempt++;
    }
  }
}

export async function fetchDriveAbout(accessToken: string): Promise<DriveAboutInfo> {
  const res = await fetchWithRetry(
    `${DRIVE_API_BASE}/about?fields=user(displayName,emailAddress,photoLink),storageQuota(limit,usage)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    let detail = '';
    try {
      const errBody = await res.json();
      detail = errBody?.error?.message ? `: ${errBody.error.message}` : '';
    } catch {
      // Ignore non-JSON error body
    }
    const err = new Error(`Google Drive API error (${res.status})${detail}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return {
    displayName: data.user?.displayName || 'Google Drive User',
    email: data.user?.emailAddress || '',
    photoLink: data.user?.photoLink,
    storageUsedBytes: Number(data.storageQuota?.usage || 0),
    storageQuotaBytes: Number(data.storageQuota?.limit || 15 * 1024 ** 3),
  };
}

export async function listDriveSubfolders(
  accessToken: string,
  parentId = 'root'
): Promise<DriveFolderItem[]> {
  const query = encodeURIComponent(
    `'${parentId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`
  );
  const res = await fetchWithRetry(
    `${DRIVE_API_BASE}/files?q=${query}&fields=files(id,name,modifiedTime)&orderBy=name&pageSize=100`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    throw new Error(`Unable to browse Google Drive folders (${res.status})`);
  }
  const data = await res.json();
  return (data.files || []) as DriveFolderItem[];
}

export async function createDriveFolder(
  accessToken: string,
  name: string,
  parentId = 'root'
): Promise<DriveFolderItem> {
  const res = await fetchWithRetry(`${DRIVE_API_BASE}/files?fields=id,name,modifiedTime`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      parents: [parentId],
    }),
  });
  if (!res.ok) {
    if (res.status === 401) {
      throw new DriveAuthExpiredError(`Google Drive session expired while creating folder "${name}" (401)`);
    }
    throw new Error(`Failed to create Drive folder "${name}" (${res.status})`);
  }
  return (await res.json()) as DriveFolderItem;
}

export async function listDriveFilesRecursive(
  accessToken: string,
  rootFolderId: string,
  signal?: AbortSignal,
  onProgress?: (info: {
    filesFound: number;
    foldersScanned: number;
    currentFolder: string;
  }) => void
): Promise<{ files: RemoteFileSnapshot[]; folderIdMap: Map<string, string> }> {
  const files: RemoteFileSnapshot[] = [];
  const folderIdMap = new Map<string, string>();
  folderIdMap.set('', rootFolderId);

  const queue: Array<{ id: string; prefix: string }> = [{ id: rootFolderId, prefix: '' }];
  let foldersScanned = 0;

  while (queue.length > 0) {
    if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
    const current = queue.shift()!;
    foldersScanned++;
    const displayFolder = current.prefix || '/';
    onProgress?.({
      filesFound: files.length,
      foldersScanned,
      currentFolder: displayFolder,
    });

    let pageToken: string | undefined;

    do {
      if (signal?.aborted) throw new DOMException('Sync paused', 'AbortError');
      const q = encodeURIComponent(`'${current.id}' in parents and trashed = false`);
      const params = new URLSearchParams({
        q: `'${current.id}' in parents and trashed = false`,
        fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum,trashed)',
        pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const res = await fetchWithRetry(
        `${DRIVE_API_BASE}/files?${params.toString()}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal,
        }
      );
      if (!res.ok) {
        if (res.status === 401) {
          throw new DriveAuthExpiredError('Google Drive session expired while listing folders (401)');
        }
        throw new Error(`Google Drive listing error (${res.status}) for ${q}`);
      }
      const data = await res.json();
      for (const item of data.files || []) {
        const relPath = current.prefix ? `${current.prefix}/${item.name}` : item.name;
        if (item.mimeType === FOLDER_MIME) {
          folderIdMap.set(relPath, item.id);
          queue.push({ id: item.id, prefix: relPath });
        } else {
          // Skip native Google Docs/Sheets/Slides without binary size in standard file sync
          if (
            typeof item.mimeType === 'string' &&
            item.mimeType.startsWith('application/vnd.google-apps.')
          ) {
            continue;
          }
          files.push({
            id: item.id,
            relativePath: relPath,
            name: item.name,
            size: Number(item.size || 0),
            modifiedTime: item.modifiedTime ? Date.parse(item.modifiedTime) : Date.now(),
            md5Checksum: item.md5Checksum,
            mimeType: item.mimeType || 'application/octet-stream',
            trashed: Boolean(item.trashed),
          });
        }
      }
      onProgress?.({
        filesFound: files.length,
        foldersScanned,
        currentFolder: displayFolder,
      });
      pageToken = data.nextPageToken;
    } while (pageToken);
  }

  return { files, folderIdMap };
}

export async function ensureDriveFolderPath(
  accessToken: string,
  rootFolderId: string,
  dirRelativePath: string,
  folderIdMap: Map<string, string>,
  inFlightFolders?: Map<string, Promise<string>>
): Promise<string> {
  const clean = dirRelativePath.replace(/^\/+|\/+$/g, '');
  if (!clean) return rootFolderId;
  if (folderIdMap.has(clean)) return folderIdMap.get(clean)!;

  const segments = clean.split('/');
  let currentPath = '';
  let parentId = rootFolderId;

  for (const segment of segments) {
    currentPath = currentPath ? `${currentPath}/${segment}` : segment;
    if (folderIdMap.has(currentPath)) {
      parentId = folderIdMap.get(currentPath)!;
      continue;
    }
    const lockKey = `${rootFolderId}::${currentPath}`;
    const existingPromise = inFlightFolders?.get(lockKey);
    if (existingPromise) {
      parentId = await existingPromise;
      continue;
    }
    const createPromise = createDriveFolder(accessToken, segment, parentId)
      .then((created) => {
        folderIdMap.set(currentPath, created.id);
        return created.id;
      })
      .finally(() => {
        inFlightFolders?.delete(lockKey);
      });
    inFlightFolders?.set(lockKey, createPromise);
    parentId = await createPromise;
  }

  return parentId;
}

export interface ResumableUploadOptions {
  accessToken: string;
  file: Blob;
  fileName: string;
  parentFolderId: string;
  existingFileId?: string;
  existingSessionUri?: string;
  chunkSizeBytes: number;
  signal?: AbortSignal;
  onSessionCreated?: (sessionUri: string) => void | Promise<void>;
  onProgress?: (
    bytesUploaded: number,
    totalBytes: number,
    sessionUri: string
  ) => void | Promise<void>;
}

export async function resumableUploadFile(
  opts: ResumableUploadOptions
): Promise<{ id: string; size: number; modifiedTime: number; md5Checksum?: string }> {
  const {
    accessToken,
    file,
    fileName,
    parentFolderId,
    existingFileId,
    chunkSizeBytes,
    signal,
    onSessionCreated,
    onProgress,
  } = opts;

  let sessionUri = opts.existingSessionUri || '';
  let offset = 0;

  // Step 1: If we have a saved sessionUri, query Google Drive for the exact last acknowledged byte!
  if (sessionUri) {
    try {
      const probeRes = await fetch(sessionUri, {
        method: 'PUT',
        headers: {
          'Content-Range': `bytes */${file.size}`,
        },
        signal,
      });
      if (probeRes.status === 200 || probeRes.status === 201) {
        const done = await probeRes.json();
        return {
          id: done.id,
          size: Number(done.size || file.size),
          modifiedTime: done.modifiedTime ? Date.parse(done.modifiedTime) : Date.now(),
          md5Checksum: done.md5Checksum,
        };
      }
      if (probeRes.status === 308) {
        offset = parseDriveResumeRange(probeRes.headers.get('Range'));
        await onProgress?.(offset, file.size, sessionUri);
      } else {
        // Session expired (404/410) -> initiate fresh resumable session
        sessionUri = '';
        offset = 0;
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      sessionUri = '';
      offset = 0;
    }
  }

  // Step 2: Initiate resumable upload session if needed
  if (!sessionUri) {
    const endpoint = existingFileId
      ? `${DRIVE_UPLOAD_BASE}/files/${existingFileId}?uploadType=resumable&fields=id,size,modifiedTime,md5Checksum`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,size,modifiedTime,md5Checksum`;
    const method = existingFileId ? 'PATCH' : 'POST';
    const metadata: Record<string, unknown> = existingFileId
      ? { name: fileName }
      : { name: fileName, parents: [parentFolderId] };

    const initRes = await fetchWithRetry(endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': file.type || 'application/octet-stream',
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify(metadata),
      signal,
    });
    if (!initRes.ok) {
      if (initRes.status === 401) {
        throw new DriveAuthExpiredError('Google Drive session expired (401)');
      }
      throw new Error(`Failed to initiate resumable upload (${initRes.status})`);
    }
    const loc = initRes.headers.get('Location');
    if (!loc) {
      throw new Error('Google Drive did not return a resumable upload session URI');
    }
    sessionUri = loc;
    await onSessionCreated?.(sessionUri);
  }

  // Handle zero-byte files cleanly
  if (file.size === 0) {
    const emptyRes = await fetchWithRetry(sessionUri, {
      method: 'PUT',
      headers: { 'Content-Length': '0' },
      signal,
    });
    if (!emptyRes.ok) {
      if (emptyRes.status === 401) {
        throw new DriveAuthExpiredError('Google Drive session expired (401)');
      }
      throw new Error(`Zero-byte upload failed (${emptyRes.status})`);
    }
    const done = await emptyRes.json();
    await onProgress?.(0, 0, sessionUri);
    return {
      id: done.id,
      size: 0,
      modifiedTime: done.modifiedTime ? Date.parse(done.modifiedTime) : Date.now(),
      md5Checksum: done.md5Checksum,
    };
  }

  // Step 3: Upload aligned chunks with checkpointing & mid-chunk 308 resume recovery
  let consecutiveChunkRecoveries = 0;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException('Upload paused', 'AbortError');
    const slicePlan = computeNextChunkSlice(offset, file.size, chunkSizeBytes);
    const chunkBlob = file.slice(slicePlan.start, slicePlan.endExclusive);

    let chunkRes: Response;
    try {
      chunkRes = await fetchWithRetry(sessionUri, {
        method: 'PUT',
        headers: {
          'Content-Range': slicePlan.contentRangeHeader,
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: chunkBlob,
        signal,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal?.aborted) throw err;
      // Mid-chunk network drop: probe Google Drive for last committed byte before failing
      if (consecutiveChunkRecoveries < 3) {
        consecutiveChunkRecoveries++;
        await new Promise((r) => setTimeout(r, computeBackoffDelayMs(consecutiveChunkRecoveries)));
        try {
          const probeRes = await fetch(sessionUri, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes */${file.size}` },
            signal,
          });
          if (probeRes.status === 200 || probeRes.status === 201) {
            const done = await probeRes.json();
            await onProgress?.(file.size, file.size, sessionUri);
            return {
              id: done.id,
              size: Number(done.size || file.size),
              modifiedTime: done.modifiedTime ? Date.parse(done.modifiedTime) : Date.now(),
              md5Checksum: done.md5Checksum,
            };
          }
          if (probeRes.status === 308) {
            offset = parseDriveResumeRange(probeRes.headers.get('Range'));
            await onProgress?.(offset, file.size, sessionUri);
            continue;
          }
        } catch (probeErr) {
          if ((probeErr as Error)?.name === 'AbortError') throw probeErr;
        }
      }
      throw err;
    }

    if (chunkRes.status === 200 || chunkRes.status === 201) {
      const done = await chunkRes.json();
      await onProgress?.(file.size, file.size, sessionUri);
      return {
        id: done.id,
        size: Number(done.size || file.size),
        modifiedTime: done.modifiedTime ? Date.parse(done.modifiedTime) : Date.now(),
        md5Checksum: done.md5Checksum,
      };
    }

    if (chunkRes.status === 308) {
      consecutiveChunkRecoveries = 0;
      const ackedOffset = parseDriveResumeRange(chunkRes.headers.get('Range'));
      offset = ackedOffset > offset ? ackedOffset : slicePlan.endExclusive;
      await onProgress?.(offset, file.size, sessionUri);
      continue;
    }

    if (chunkRes.status === 401) {
      throw new DriveAuthExpiredError('Google Drive session expired mid-upload (401)');
    }

    throw new Error(`Chunk upload failed at offset ${offset} (HTTP ${chunkRes.status})`);
  }

  throw new Error('Resumable upload ended unexpectedly without confirmation');
}

export async function downloadDriveFileChunked(opts: {
  accessToken: string;
  fileId: string;
  totalBytes: number;
  startOffset: number;
  chunkSizeBytes: number;
  signal?: AbortSignal;
  onChunk: (chunk: Uint8Array, nextOffset: number) => Promise<void>;
}): Promise<void> {
  const { accessToken, fileId, totalBytes, chunkSizeBytes, signal, onChunk } = opts;
  let offset = Math.max(0, opts.startOffset);

  if (totalBytes === 0) {
    await onChunk(new Uint8Array(0), 0);
    return;
  }

  while (offset < totalBytes) {
    if (signal?.aborted) throw new DOMException('Download paused', 'AbortError');
    const endInclusive = Math.min(offset + chunkSizeBytes - 1, totalBytes - 1);
    const res = await fetchWithRetry(`${DRIVE_API_BASE}/files/${fileId}?alt=media`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Range: `bytes=${offset}-${endInclusive}`,
      },
      signal,
    });
    if (!res.ok && res.status !== 206) {
      if (res.status === 401) {
        throw new DriveAuthExpiredError('Google Drive session expired mid-download (401)');
      }
      throw new Error(`Download failed at byte ${offset} (HTTP ${res.status})`);
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const nextOffset = offset + buf.byteLength;
    await onChunk(buf, nextOffset);
    offset = nextOffset;
    if (buf.byteLength === 0) break;
  }
}

export async function deleteDriveFile(
  accessToken: string,
  fileId: string,
  deleteToTrash = true
): Promise<void> {
  if (deleteToTrash) {
    const res = await fetchWithRetry(`${DRIVE_API_BASE}/files/${fileId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ trashed: true }),
    });
    if (!res.ok) {
      if (res.status === 401) {
        throw new DriveAuthExpiredError('Google Drive session expired (401)');
      }
      throw new Error(`Failed to move file to Google Drive trash (${res.status})`);
    }
    return;
  }

  const res = await fetchWithRetry(`${DRIVE_API_BASE}/files/${fileId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    if (res.status === 401) {
      throw new DriveAuthExpiredError('Google Drive session expired (401)');
    }
    throw new Error(`Failed to permanently delete Drive file (${res.status})`);
  }
}

export async function getDriveStartPageToken(accessToken: string): Promise<string> {
  const res = await fetchWithRetry(`${DRIVE_API_BASE}/changes/startPageToken`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Unable to fetch Drive delta token (${res.status})`);
  }
  const data = await res.json();
  return data.startPageToken || '';
}
