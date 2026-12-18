import {
  skipCheckingErrorsInLog,
  test,
  TExecutionContext,
  useWebdriver,
} from '../../helpers/webdriver';
import {
  clickGoLive,
  prepareToGoLive,
  stopStream,
  submit,
  waitForSettingsWindowLoaded,
  waitForStreamStart,
} from '../../helpers/modules/streaming';
import { addDummyAccount, withUser } from '../../helpers/webdriver/user';
import { fillForm, useForm } from '../../helpers/modules/forms';
import {
  click,
  clickButton,
  closeWindow,
  focusChild,
  focusMain,
  selectElements,
  waitForDisplayed,
} from '../../helpers/modules/core';
import {
  fetchMock,
  fetchMockCalls,
  installFetchMock,
  resetFetchMock,
} from '../../helpers/webdriver/network';
import { showUploadForm, recordClip } from '../../helpers/modules/recording';
import { getApiClient } from '../../helpers/api-client';
import {
  EStreamingState,
  IStreamingServiceApi,
} from '../../../app/services/streaming/streaming-api';

// not a react hook
// eslint-disable-next-line react-hooks/rules-of-hooks
useWebdriver();

/**
 * Click the displayed button with this text. promptAction's modal keeps antd's own OK button,
 * labelled Close and hidden, ahead of the footer's real Close in the DOM, so `button=Close`
 * alone finds the hidden one first and is never clickable.
 */
async function clickVisibleButton(buttonText: string) {
  for (const $button of await selectElements(`button=${buttonText}`)) {
    if (await $button.isDisplayed()) {
      await click($button);
      return;
    }
  }
  throw new Error(`No displayed button with the text ${buttonText}`);
}

const PROGRESS_CANCEL = '.button--default=Cancel';

interface IMockedResponse {
  status: number;
  body: object;
}

/**
 * Mock the X calls a recording upload makes. Every call succeeds unless overridden: the Streamlabs
 * X info lookup the form makes first, a non-Premium account, then initialize, append, finalize and
 * the Post. Leaves the main window focused, ready to drive the upload form.
 * @param overrides - the info lookup, the account lookup, the initialize or finalize call, or the
 * processing status check, to make it fail or stay pending instead
 */
async function mockXApi(
  t: TExecutionContext,
  overrides: {
    info?: IMockedResponse;
    account?: IMockedResponse;
    initialize?: IMockedResponse;
    finalize?: IMockedResponse;
    status?: IMockedResponse;
  } = {},
) {
  const info = overrides.info ?? { status: 200, body: {} };
  await fetchMock(t, /\/api\/v5\/slobs\/twitter\/info/, info.status, info.body);
  const account = overrides.account ?? {
    status: 200,
    body: { data: { subscription_type: 'None', verified: false } },
  };
  const finalize = overrides.finalize ?? { status: 200, body: { data: {} } };
  const status = overrides.status ?? {
    status: 200,
    body: { data: { processing_info: { state: 'succeeded' } } },
  };

  await fetchMock(t, /^https:\/\/api\.x\.com\/2\/users\/me/, account.status, account.body);
  const initialize = overrides.initialize ?? {
    status: 200,
    body: { data: { id: 'mock-media-1' } },
  };

  await fetchMock(
    t,
    /^https:\/\/api\.x\.com\/2\/media\/upload\/initialize/,
    initialize.status,
    initialize.body,
  );
  await fetchMock(t, /^https:\/\/api\.x\.com\/2\/media\/upload\/mock-media-1\/append/, 204);
  await fetchMock(
    t,
    /^https:\/\/api\.x\.com\/2\/media\/upload\/mock-media-1\/finalize/,
    finalize.status,
    finalize.body,
  );
  await fetchMock(
    t,
    /^https:\/\/api\.x\.com\/2\/media\/upload\?command=STATUS/,
    status.status,
    status.body,
  );
  await fetchMock(t, /^https:\/\/api\.x\.com\/2\/tweets$/, 200, { data: { id: 'mock-post-1' } });
  await focusMain();
}

/** The X API calls the mocks have seen, oldest first, as `METHOD url` strings */
async function xApiCalls(t: TExecutionContext) {
  // fetchMockCalls focuses the worker window, so refocus main for the UI checks that follow
  const calls = await fetchMockCalls(t);
  await focusMain();
  return calls.filter(call => call.includes('api.x.com/2/'));
}

/**
 * Start an upload whose processing never finishes, so the progress modal stays up with its
 * Cancel button, then click that button.
 * @param statusAfterCancel - what X answers to the next processing status check
 */
async function startUploadAndCancel(t: TExecutionContext, statusAfterCancel: IMockedResponse) {
  await resetFetchMock(t);
  await mockXApi(t, {
    finalize: {
      status: 200,
      body: { data: { processing_info: { state: 'pending', check_after_secs: 3 } } },
    },
    status: statusAfterCancel,
  });
  await showUploadForm('x-twitter', 'x-post');
  await fillForm('x-post', { text: 'Streamlabs e2e cancel' });
  await clickButton('Upload');
  // The progress modal's own button. The form's closing modal also has a Cancel, but not this class.
  await waitForDisplayed(PROGRESS_CANCEL, {
    timeout: 30000,
    timeoutMsg: 'The upload progress modal did not appear',
  });
  await click(PROGRESS_CANCEL);
}

// TODO: Re-enable X streaming once backend fix is deployed
test.skip('Streaming to X', withUser('twitch', { prime: true, multistream: true }), async t => {
  await addDummyAccount('twitter');

  await prepareToGoLive();
  await clickGoLive();
  await waitForSettingsWindowLoaded();

  await fillForm({
    twitter: true,
  });
  await waitForSettingsWindowLoaded();
  await waitForDisplayed('div[data-name="twitter-settings"]');

  await fillForm({
    title: 'Test stream',
    twitchGame: 'Fortnite',
  });
  await submit();
  await waitForDisplayed('span=Update settings for X (Twitter)', { timeout: 10000 });
  await waitForStreamStart();
  await stopStream();
  t.pass();
});

/** The Streamlabs X info lookup, for an account with this X subscription and follower count */
function xInfo(subscriptionType: string, followers: number): IMockedResponse {
  return {
    status: 200,
    body: {
      user: { subscription_type: subscriptionType, public_metrics: { followers_count: followers } },
    },
  };
}

/**
 * Open the Go Live window and submit it with X enabled. The window reads the X info lookup when it
 * opens and when X is toggled on, so mock the lookup first.
 * @param enableX - toggle X on. Only the first attempt in a test does: the switch helper can't read
 * a switch's state, so filling `twitter: true` when X is already on would turn it off
 */
async function submitGoLiveWithX(enableX: boolean) {
  await clickGoLive();
  await waitForSettingsWindowLoaded();
  if (enableX) {
    await fillForm({ twitter: true });
    await waitForSettingsWindowLoaded();
  }
  await waitForDisplayed('div[data-name="twitter-settings"]');
  await fillForm({ title: 'Test stream', twitchGame: 'Fortnite' });
  await waitForSettingsWindowLoaded();
  await submit();
}

/** Confirm going live with X started the stream, then stop it */
async function confirmGoLiveStarted(caseName: string) {
  await waitForDisplayed('span=Update settings for X (Twitter)', {
    timeout: 10000,
    timeoutMsg: `${caseName}: the Go Live checklist did not reach X`,
  });
  await waitForStreamStart();
  await stopStream();
}

/** Confirm the Go Live window refused X for an ineligible account, then close it */
async function confirmGoLiveBlocked(t: TExecutionContext, caseName: string) {
  await focusChild();
  await waitForDisplayed('.ant-alert-message*=X requires X Premium or', {
    timeout: 15000,
    timeoutMsg: `${caseName}: the X eligibility error was not shown`,
  });
  const { streamingStatus } = (await getApiClient())
    .getResource<IStreamingServiceApi>('StreamingService')
    .getModel();
  t.is(
    streamingStatus,
    EStreamingState.Offline,
    `${caseName}: the stream started for an ineligible X account`,
  );
  await closeWindow('child');
}

test(
  'X go-live is blocked without X Premium or 1,000 followers',
  withUser('twitch', { prime: true, multistream: true }),
  async t => {
    // The refused attempts log the X eligibility error on purpose
    skipCheckingErrorsInLog();
    await addDummyAccount('twitter');
    await prepareToGoLive();
    await installFetchMock(t);

    // Case 1: no subscription and 999 followers is one short
    await mockXApi(t, { info: xInfo('None', 999) });
    await submitGoLiveWithX(true);
    await confirmGoLiveBlocked(t, 'Case 1');

    // Case 2: X Basic doesn't count as X Premium
    await resetFetchMock(t);
    await mockXApi(t, { info: xInfo('Basic', 1) });
    await submitGoLiveWithX(false);
    await confirmGoLiveBlocked(t, 'Case 2');

    // Case 3: a failed info lookup leaves the decision to X, so it doesn't block, even right
    // after an ineligible account
    await resetFetchMock(t);
    await mockXApi(t, { info: { status: 500, body: { message: 'mock info failure' } } });
    await submitGoLiveWithX(false);
    await confirmGoLiveStarted('Case 3');
    t.pass();
  },
);

test(
  'X go-live is allowed with X Premium or 1,000 followers',
  withUser('twitch', { prime: true, multistream: true }),
  async t => {
    await addDummyAccount('twitter');
    await prepareToGoLive();
    await installFetchMock(t);

    // Case 1: 1,000 followers is enough without a subscription
    await mockXApi(t, { info: xInfo('None', 1000) });
    await submitGoLiveWithX(true);
    await confirmGoLiveStarted('Case 1');

    // Case 2: X Premium with 1 follower
    await resetFetchMock(t);
    await mockXApi(t, { info: xInfo('Premium', 1) });
    await submitGoLiveWithX(false);
    await confirmGoLiveStarted('Case 2');

    // Case 3: X Premium+ with 1 follower
    await resetFetchMock(t);
    await mockXApi(t, { info: xInfo('PremiumPlus', 1) });
    await submitGoLiveWithX(false);
    await confirmGoLiveStarted('Case 3');

    // Case 4: an info response without the account's details leaves the decision to X
    await resetFetchMock(t);
    await mockXApi(t, { info: { status: 200, body: { categories: [] } } });
    await submitGoLiveWithX(false);
    await confirmGoLiveStarted('Case 4');
    t.pass();
  },
);

test('Post a recording to X', withUser('twitch', { prime: true }), async t => {
  // The dummy X account can't really post, so the upload is expected to fail
  skipCheckingErrorsInLog();
  await addDummyAccount('twitter');
  await recordClip();

  // Cancel closes the form without uploading
  await showUploadForm('x-twitter', 'x-post');
  await clickButton('Cancel');
  await waitForDisplayed('[data-name="x-post"]', { reverse: true });

  // Submitting with the dummy token shows the upload error to the user
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'Streamlabs e2e post test' });
  await clickButton('Upload');
  await waitForDisplayed('span*=Upload to X failed', { timeout: 60000 });
  await clickVisibleButton('Close');

  // From here the X API is mocked. Each case resets the mocks and sets its own responses.
  await installFetchMock(t);

  // Case 1: an account without X Premium is held to 280 characters, so a longer post is
  // refused before anything is uploaded
  await mockXApi(t);
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'x'.repeat(281) });
  await clickButton('Upload');
  await waitForDisplayed('span=X posts are limited to 280 characters', {
    timeout: 10000,
    timeoutMsg: 'Case 1: the 281 character post was not refused for a non-Premium account',
  });
  // The refused form reopens with the text kept, so nothing typed is lost
  await waitForDisplayed('[data-name="x-post"]', {
    timeout: 10000,
    timeoutMsg: 'Case 1: the refused form did not reopen',
  });
  t.is(
    (await useForm('x-post').readFields()).text,
    'x'.repeat(281),
    'Case 1: the reopened form lost the post text',
  );
  await clickButton('Cancel');
  await waitForDisplayed('[data-name="x-post"]', { reverse: true });

  // Case 2: X rejecting the finalize call shows its reason to the user
  await resetFetchMock(t);
  await mockXApi(t, { finalize: { status: 500, body: { detail: 'mock finalize failure' } } });
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'Streamlabs e2e finalize failure' });
  await clickButton('Upload');
  await waitForDisplayed('.ant-modal-confirm-content*=mock finalize failure', {
    timeout: 60000,
    timeoutMsg: 'Case 2: the finalize failure reason was not shown',
  });
  await clickVisibleButton('Close');

  // Case 3: X failing to process the video shows its reason to the user
  await resetFetchMock(t);
  await mockXApi(t, {
    finalize: {
      status: 200,
      body: {
        data: {
          processing_info: { state: 'failed', error: { message: 'mock processing failure' } },
        },
      },
    },
  });
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'Streamlabs e2e processing failure' });
  await clickButton('Upload');
  await waitForDisplayed('.ant-modal-confirm-content*=mock processing failure', {
    timeout: 60000,
    timeoutMsg: 'Case 3: the video processing failure reason was not shown',
  });
  await clickVisibleButton('Close');

  // Case 4: a token without the needed scope asks to remerge instead of opening the form
  await resetFetchMock(t);
  await mockXApi(t, {
    account: {
      status: 403,
      body: {
        type: 'https://api.x.com/2/problems/missing-scopes',
        title: 'Forbidden',
        detail: 'mock missing scope',
      },
    },
  });
  await click('i.icon-x-twitter');
  await waitForDisplayed('span=X needs more access', {
    timeout: 10000,
    timeoutMsg: 'Case 4: the remerge prompt was not shown when opening the form',
  });
  t.is(
    (await selectElements('[data-name="x-post"]')).length,
    0,
    'Case 4: the X post form opened although the token lacks a scope',
  );
  await clickVisibleButton('Close');

  // Case 4b: a token that can read the account but lacks the post scopes passes the form's check,
  // so X refuses the upload itself. That must ask to remerge, not show the raw X API error.
  await resetFetchMock(t);
  await mockXApi(t, {
    initialize: {
      status: 403,
      body: {
        type: 'https://api.x.com/2/problems/missing-scopes',
        title: 'Forbidden',
        detail: 'mock missing post scope',
      },
    },
  });
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'Streamlabs e2e missing post scope' });
  await clickButton('Upload');
  await waitForDisplayed('span=Upload to X failed', {
    timeout: 30000,
    timeoutMsg: 'Case 4b: the upload failure was not shown',
  });
  // The remerge prompt's message replaces the X API error text
  await waitForDisplayed('.ant-modal-confirm-content*=Remerge your X account', {
    timeout: 10000,
    timeoutMsg: 'Case 4b: a missing post scope showed the X API error instead of asking to remerge',
  });
  await clickVisibleButton('Close');

  // Case 4c: Streamlabs reports the linked X account needs a remerge (e.g. access was revoked),
  // so opening the form asks to remerge instead
  await resetFetchMock(t);
  await mockXApi(t, { info: { status: 200, body: { reauth_required: true } } });
  await click('i.icon-x-twitter');
  await waitForDisplayed('span=X needs more access', {
    timeout: 10000,
    timeoutMsg: 'Case 4c: the remerge prompt was not shown when Streamlabs asked for a remerge',
  });
  t.is(
    (await selectElements('[data-name="x-post"]')).length,
    0,
    'Case 4c: the X post form opened although Streamlabs asked for a remerge',
  );
  await clickVisibleButton('Close');

  // Case 4d: a failed Streamlabs info lookup doesn't block posting, so the form still opens
  await resetFetchMock(t);
  await mockXApi(t, { info: { status: 500, body: { message: 'mock info failure' } } });
  await showUploadForm('x-twitter', 'x-post');
  await clickButton('Cancel');
  await waitForDisplayed('[data-name="x-post"]', { reverse: true });

  // Case 5: with every call succeeding, the upload runs through to the Post and hands off to X
  await resetFetchMock(t);
  await mockXApi(t);
  await showUploadForm('x-twitter', 'x-post');
  await useForm('x-post').fillForm({ text: 'Streamlabs e2e mocked post test' });
  await clickButton('Upload');
  await waitForDisplayed('p=Opening in X', {
    timeout: 60000,
    interval: 250,
    timeoutMsg: 'Case 5: the mocked upload did not reach the hand-off to X',
  });

  // The mocks were reset for this case, and the short clip fits one append chunk, so the
  // account lookup and each upload step are called once
  const xCalls = await xApiCalls(t);
  t.deepEqual(
    xCalls,
    [
      'GET https://api.x.com/2/users/me?user.fields=subscription_type,verified',
      'POST https://api.x.com/2/media/upload/initialize',
      'POST https://api.x.com/2/media/upload/mock-media-1/append',
      'POST https://api.x.com/2/media/upload/mock-media-1/finalize',
      'POST https://api.x.com/2/tweets',
    ],
    `Case 5: the upload should initialize, append, finalize and then post, got: ${xCalls.join(
      ', ',
    )}`,
  );

  // Case 6: canceling while X is still processing the video stops the upload and posts nothing
  await waitForDisplayed('p=Opening in X', {
    reverse: true,
    timeout: 15000,
    timeoutMsg: 'Case 6: the hand-off modal from Case 5 did not close',
  });
  await startUploadAndCancel(t, {
    status: 200,
    body: { data: { processing_info: { state: 'pending', check_after_secs: 1 } } },
  });
  await waitForDisplayed(PROGRESS_CANCEL, {
    reverse: true,
    timeout: 30000,
    timeoutMsg: 'Case 6: the canceled upload did not close its progress modal',
  });
  const canceledCalls = await xApiCalls(t);
  t.true(
    canceledCalls.some(call => call.includes('command=STATUS')),
    `Case 6: processing was never polled, so the cancel was not tested, got: ${canceledCalls.join(
      ', ',
    )}`,
  );
  t.false(
    canceledCalls.includes('POST https://api.x.com/2/tweets'),
    `Case 6: a canceled upload still posted, got: ${canceledCalls.join(', ')}`,
  );

  // Case 7: canceling when X finishes processing before the next check must also post nothing.
  // The uploader checks for a cancel again right before the Post.
  await startUploadAndCancel(t, {
    status: 200,
    body: { data: { processing_info: { state: 'succeeded' } } },
  });
  await waitForDisplayed(PROGRESS_CANCEL, {
    reverse: true,
    timeout: 30000,
    timeoutMsg: 'Case 7: the progress modal did not close after the cancel',
  });
  const lateCalls = await xApiCalls(t);
  t.true(
    lateCalls.some(call => call.includes('command=STATUS')),
    `Case 7: processing was never polled, so the cancel was not tested, got: ${lateCalls.join(
      ', ',
    )}`,
  );
  t.false(
    lateCalls.includes('POST https://api.x.com/2/tweets'),
    `Case 7: a canceled upload still posted once processing finished, got: ${lateCalls.join(', ')}`,
  );
});
