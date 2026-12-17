import fs from 'fs';
import path from 'path';
import mime from 'mime';
import { platformRequest } from '../utils';

export interface IYoutubeVideoUploadOptions {
  title: string;
  description: string;
  privacyStatus: TPrivacyStatus;
  categoryId?: string;
  tags?: string[];
  selfDeclaredMadeForKids?: boolean;
  thumbnail?: string;
  language?: string;
}

interface IUploadProgress {
  uploadedBytes: number;
  totalBytes: number;
}

/**
 * This object is extremely extensive, but for right now we
 * are just defining typings for what we use.
 */
export interface IYoutubeUploadResponse {
  id: string;
}

export type TPrivacyStatus = 'private' | 'public' | 'unlisted';
type TProgressCallback = (progress: IUploadProgress) => void;

// Chunks must be a multiple of 256 KB, and larger chunks are more efficient
const CHUNK_SIZE = 32 * 256 * 1024; // 8 MB
// Statuses YouTube says an upload can be resumed after
const RETRYABLE_STATUSES = [500, 502, 503, 504];
const MAX_RETRIES = 5;
// A 308 that never moves the position forward means we can't see the Range header
const MAX_STALLED_CHUNKS = 3;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The next byte to send, from a 308's Range header ("bytes=0-999999" -> 1000000). No Range means none received. */
function nextByteFrom(response: Response) {
  const match = /(\d+)-(\d+)/.exec(response.headers.get('Range') ?? '');
  return match ? Number(match[2]) + 1 : 0;
}

/** Retry-After when YouTube sends it, otherwise exponential backoff with jitter */
function retryDelayMs(attempt: number, response: Response | null) {
  const retryAfter = Number(response?.headers.get('Retry-After'));
  if (retryAfter > 0) return retryAfter * 1000;
  return Math.min(2 ** (attempt - 1) * 1000, 32000) + Math.random() * 1000;
}

/**
 * Uploads a video with YouTube's resumable upload protocol
 */
export class YoutubeUploader {
  uploadVideo(
    filePath: string,
    options: IYoutubeVideoUploadOptions,
    onProgress: TProgressCallback,
  ): { cancel: () => void; complete: Promise<IYoutubeUploadResponse> } {
    let cancelRequested = false;

    // Slightly weird structure here is to support returning both
    // a promise for when the upload is finished, and a function
    // that can be used to cancel the upload
    async function doUpload(): Promise<IYoutubeUploadResponse> {
      // Size the file from the open handle, so it can't change between the check and the reads
      const file = await fs.promises.open(filePath, 'r');
      try {
        return await uploadFile(file);
      } finally {
        // The handle opens before the upload session starts, so the close lives here and covers
        // every exit of uploadFile: success, an error, a cancel, or a failed session start
        await file.close();
      }
    }

    async function uploadFile(file: fs.promises.FileHandle): Promise<IYoutubeUploadResponse> {
      const type = mime.getType(path.parse(filePath).ext) ?? 'application/octet-stream';
      const totalBytes = (await file.stat()).size;

      onProgress({ totalBytes, uploadedBytes: 0 });

      // Step 1: start the session, `platformRequest` adds the auth header and refreshes on 401.
      const result = await platformRequest(
        'youtube',
        {
          url:
            'https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status&mine=true&uploadType=resumable',
          method: 'POST',
          headers: {
            'X-Upload-Content-Length': totalBytes.toString(),
            'X-Upload-Content-Type': type,
          },
          body: JSON.stringify({
            snippet: {
              title: options.title,
              description: options.description,
              categoryId: options.categoryId,
              tags: options.tags,
              defaultLanguage: options.language,
              defaultAudioLanguage: options.language,
            },
            status: {
              privacyStatus: options.privacyStatus,
              selfDeclaredMadeForKids: options.selfDeclaredMadeForKids,
            },
          }),
        },
        true,
        false,
      ).catch(async (e: unknown) => {
        // Surface YouTube's reason (e.g. a 401 or a missing scope) instead of a bare Response
        if (e instanceof Response) {
          const body = await e.text();
          let detail = body;
          let reason: string | undefined;
          try {
            const json = JSON.parse(body);
            detail = json.error?.message ?? body;
            reason = json.error?.errors?.[0]?.reason;
          } catch {
            // not JSON; show the raw body
          }
          const error: Error & { missingScopes?: boolean } = new Error(
            `YouTube API request failed (${e.status}): ${detail}`,
          );
          // A 401 here outlived the token refresh; a missing scope is a 403 insufficientPermissions
          error.missingScopes = e.status === 401 || reason === 'insufficientPermissions';
          throw error;
        }
        throw e;
      });

      const uploadLocation = result.headers.get('Location');
      if (!uploadLocation) {
        result.text().then(text => {
          console.log(`Got ${result.status} response from YT Upload`);
          console.log(text);
        });

        throw new Error('Did not receive upload location header!');
      }

      const buffer = Buffer.alloc(CHUNK_SIZE);

      // The session URL is pre-signed, so these calls don't need auth
      async function putChunk(offset: number) {
        const size = Math.min(CHUNK_SIZE, totalBytes - offset);
        const { bytesRead } = await file.read(buffer, 0, size, offset);
        if (bytesRead !== size) {
          throw new Error(
            `Did not read expected number of bytes from video, Expected: ${size} Actual: ${bytesRead}`,
          );
        }

        return fetch(
          new Request(uploadLocation!, {
            method: 'PUT',
            headers: {
              'Content-Type': type,
              'Content-Range': `bytes ${offset}-${offset + size - 1}/${totalBytes}`,
            },
            body: new Blob([buffer.subarray(0, size)]),
          }),
        );
      }

      // Asks YouTube how much it has, after an interruption
      function queryStatus() {
        return fetch(
          new Request(uploadLocation!, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes */${totalBytes}` },
            body: new Blob([]),
          }),
        );
      }

      let offset = 0;
      let acknowledged = 0;
      let attempt = 0;
      let stalled = 0;
      let needsStatus = false;

      while (true) {
        if (cancelRequested) return Promise.reject('The upload was canceled');

        let response: Response | null = null;
        try {
          response = needsStatus ? await queryStatus() : await putChunk(offset);
        } catch (e: unknown) {
          // A dropped connection is resumable like a 5xx; a failed file read is not
          if (!(e instanceof TypeError)) throw e;
        }

        if (response && [200, 201].includes(response.status)) {
          // The last chunk's 200/201 is the only signal for it, so report it before returning
          onProgress({ totalBytes, uploadedBytes: totalBytes });
          // Final upload call contains info about the created video
          return (await response.json()) as IYoutubeUploadResponse;
        }

        if (response?.status === 308) {
          // If the Range header can't be read (it isn't CORS-safelisted), a 308 after a chunk
          // means YouTube took it, which is all the old uploader assumed
          const next =
            needsStatus || response.headers.has('Range')
              ? nextByteFrom(response)
              : Math.min(offset + CHUNK_SIZE, totalBytes);
          if (!needsStatus) {
            stalled = next > offset ? 0 : stalled + 1;
            if (stalled >= MAX_STALLED_CHUNKS) {
              throw new Error('The YouTube upload stopped making progress');
            }
          }
          // Only progress past what YouTube already confirmed earns fresh retries. Comparing with
          // the offset would let a rewind to 0 and a replay of the same chunks retry forever.
          if (next > acknowledged) {
            attempt = 0;
            acknowledged = next;
          }
          offset = next;
          needsStatus = false;
          onProgress({ totalBytes, uploadedBytes: offset });
          continue;
        }

        if (response?.status === 404) {
          throw new Error('The YouTube upload session expired. Please start the upload again.');
        }

        if (response && !RETRYABLE_STATUSES.includes(response.status)) {
          throw new Error(
            `Got unexpected video chunk upload status ${response.status}: ${await response.text()}`,
          );
        }

        // Resumable failure: back off, then ask YouTube where to resume from
        attempt += 1;
        if (attempt > MAX_RETRIES) {
          throw new Error(`The YouTube upload failed after ${MAX_RETRIES} retries`);
        }
        await sleep(retryDelayMs(attempt, response));
        needsStatus = true;
      }
    }

    return {
      cancel: () => (cancelRequested = true),
      complete: doUpload(),
    };
  }
}
