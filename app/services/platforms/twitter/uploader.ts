import fs from 'fs';
import path from 'path';
import mime from 'mime';
import { platformRequest } from '../utils';
import type { IPlatformRequest } from '../index';

/** Media fields other than media_ids; the uploader always sets media_ids itself. */
export interface IXMediaOptions {
  description?: string;
  title?: string;
  preview_media_id?: string;
  tagged_user_ids?: string[];
  embeddable?: boolean;
  call_to_actions?: {
    app_install?: {
      app_store_id?: string;
      ipad_app_store_id?: string;
      play_store_id?: string;
    };
    visit_site?: { url: string };
    watch_now?: { url: string };
  };
}

/** Body of POST /2/tweets. Every field the X API accepts is listed here. */
export interface IXPostOptions {
  text?: string;
  card_uri?: string;
  clip?: { post_id: string; start_seconds: number; end_seconds: number };
  community_id?: string;
  direct_message_deep_link?: string;
  edit_options?: { previous_post_id: string };
  for_super_followers_only?: boolean;
  geo?: { place_id: string };
  made_with_ai?: boolean;
  media?: IXMediaOptions;
  nullcast?: boolean;
  paid_partnership?: boolean;
  /** X drops reply_settings on polls; it has no effect. */
  poll?: {
    options: string[];
    duration_minutes: number;
    reply_settings?: TXReplySettings;
  };
  quote_tweet_id?: string;
  /** X drops auto_populate_reply_metadata; it has no effect. */
  reply?: {
    in_reply_to_tweet_id: string;
    exclude_reply_user_ids?: string[];
    auto_populate_reply_metadata?: boolean;
  };
  reply_settings?: TXReplySettings;
  share_with_followers?: boolean;
}

export type TXReplySettings = 'following' | 'mentionedUsers' | 'subscribers' | 'verified';

export interface IXPostResponse {
  id: string;
}

export interface IXAccountType {
  isPremium: boolean;
  isVerified: boolean;
  /** X rejected the token for lacking a scope (users.read); remerging the account fixes it */
  missingScope: boolean;
  /** The lookup failed, so whether the account has X Premium is unknown */
  lookupFailed: boolean;
}

/** An account with no X Premium, unverified, with every scope */
export const NO_X_ACCOUNT_TYPE: IXAccountType = {
  isPremium: false,
  isVerified: false,
  missingScope: false,
  lookupFailed: false,
};

interface IXRequestError extends Error {
  missingScopes?: boolean;
}

interface IUploadProgress {
  uploadedBytes: number;
  totalBytes: number;
}

type TProgressCallback = (progress: IUploadProgress) => void;

interface IProcessingInfo {
  state: 'pending' | 'in_progress' | 'succeeded' | 'failed';
  check_after_secs?: number;
  error?: { message?: string };
}

// subscription_type is None, Basic, Premium or PremiumPlus. The Create Post docs allow more than
// 280 characters "unless the account has X Premium" and don't say whether Basic counts; it doesn't.
export const NON_PREMIUM_SUBSCRIPTION_TYPES = ['None', 'Basic'];

/**
 * X's weighted code point ranges (twitter-text's config): these count 1 toward a post's length,
 * every other code point (CJK, emoji, ...) counts 2.
 */
export const LIGHT_RANGES = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];

const X_API = 'https://api.x.com/2';
// The 5 MB append segment limit isn't in X's v2 docs; stay under it to be safe
const CHUNK_SIZE = 4 * 1024 * 1024;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Uploads a video to X with the chunked media upload API, then creates a Post
 * that carries it. Mirrors YoutubeUploader's shape: returns a cancel function
 * and a completion promise.
 */
export class TwitterUploader {
  uploadVideo(
    filePath: string,
    options: IXPostOptions,
    onProgress: TProgressCallback,
  ): { cancel: () => void; complete: Promise<IXPostResponse> } {
    let cancelRequested = false;

    const doUpload = async (): Promise<IXPostResponse> => {
      const type = mime.getType(path.parse(filePath).ext) ?? 'video/mp4';

      // Size the file from the open handle, so it can't change between the check and the reads
      const handle = await fs.promises.open(filePath, 'r');
      let mediaId: string;
      try {
        const totalBytes = (await handle.stat()).size;

        onProgress({ totalBytes, uploadedBytes: 0 });

        const init = await this.callX(`${X_API}/media/upload/initialize`, {
          method: 'POST',
          body: JSON.stringify({
            media_type: type,
            total_bytes: totalBytes,
            media_category: 'tweet_video',
          }),
        });
        const { data: initData } = (await init.json()) as { data: { id: string } };
        mediaId = initData.id;

        const buffer = Buffer.alloc(CHUNK_SIZE);
        let uploadedBytes = 0;
        let segmentIndex = 0;

        while (uploadedBytes < totalBytes) {
          if (cancelRequested) throw new Error('The upload was canceled');

          const size = Math.min(CHUNK_SIZE, totalBytes - uploadedBytes);
          const { bytesRead } = await handle.read(buffer, 0, size, uploadedBytes);
          if (bytesRead !== size) {
            throw new Error(
              `Did not read expected number of bytes, expected ${size}, got ${bytesRead}`,
            );
          }

          const form = new FormData();
          form.append('segment_index', String(segmentIndex));
          form.append('media', new Blob([buffer.subarray(0, size)]), path.basename(filePath));
          await this.callX(`${X_API}/media/upload/${mediaId}/append`, {
            method: 'POST',
            body: form,
          });

          uploadedBytes += size;
          segmentIndex += 1;
          onProgress({ totalBytes, uploadedBytes });
        }
      } finally {
        await handle.close();
      }

      const finalize = await this.callX(`${X_API}/media/upload/${mediaId}/finalize`, {
        method: 'POST',
      });
      const { data: finalData } = (await finalize.json()) as {
        data: { processing_info?: IProcessingInfo };
      };

      // Poll until X has finished processing the video
      let info = finalData.processing_info;
      while (info && info.state !== 'succeeded') {
        // Throw error before the failed check so a cancel that crosses a failed status isn't shown as an error
        if (cancelRequested) throw new Error('The upload was canceled');
        if (info.state === 'failed') {
          throw new Error(
            `X could not process the video: ${info.error?.message ?? 'unknown error'}`,
          );
        }

        await sleep((info.check_after_secs ?? 1) * 1000);
        const status = await this.callX(`${X_API}/media/upload?command=STATUS&media_id=${mediaId}`);
        const { data: statusData } = (await status.json()) as {
          data: { processing_info?: IProcessingInfo };
        };
        info = statusData.processing_info;
      }

      if (cancelRequested) throw new Error('The upload was canceled');

      const { media, ...postFields } = options;
      const post = await this.callX(`${X_API}/tweets`, {
        method: 'POST',
        body: JSON.stringify({ ...postFields, media: { ...media, media_ids: [mediaId] } }),
      });
      const { data: postData } = (await post.json()) as { data: { id: string } };
      return { id: postData.id };
    };

    return {
      cancel: () => (cancelRequested = true),
      complete: doUpload(),
    };
  }

  /** Whether the signed-in account has X Premium, is verified, or lacks a scope */
  async fetchAccountType(): Promise<IXAccountType> {
    try {
      // callX throws on a failed response
      const response = await this.callX(`${X_API}/users/me?user.fields=subscription_type,verified`);
      const { data } = (await response.json()) as {
        data?: { subscription_type?: string; verified?: boolean };
      };
      return {
        ...NO_X_ACCOUNT_TYPE,
        isPremium: !NON_PREMIUM_SUBSCRIPTION_TYPES.includes(data?.subscription_type ?? ''),
        isVerified: !!data?.verified,
      };
    } catch (e: unknown) {
      console.error('Failed to read X account type', e);
      return {
        ...NO_X_ACCOUNT_TYPE,
        missingScope: !!(e as IXRequestError).missingScopes,
        lookupFailed: true,
      };
    }
  }

  /**
   * Authorized call to the X API. Surfaces the X error body (e.g. a 403 for an
   * over-length video) instead of a bare status code.
   */
  private async callX(url: string, init: Omit<IPlatformRequest, 'url'> = {}): Promise<Response> {
    try {
      return await platformRequest('twitter', { ...init, url }, true, false);
    } catch (e: unknown) {
      if (e instanceof Response) {
        const body = await e.text();
        let detail = body;
        let problemType: string | undefined;
        try {
          const json = JSON.parse(body);
          detail = json.detail ?? json.errors?.[0]?.message ?? json.title ?? body;
          problemType = json.type;
        } catch {
          // not JSON; show the raw body
        }
        const error: IXRequestError = new Error(`X API request failed (${e.status}): ${detail}`);
        // X answers a token without a required scope with a 403 of this problem type
        error.missingScopes = e.status === 403 && !!problemType?.endsWith('/missing-scopes');
        throw error;
      }
      throw e;
    }
  }
}
