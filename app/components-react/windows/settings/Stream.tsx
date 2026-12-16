import React, { useEffect, useMemo, useState } from 'react';
import { $t } from '../../../services/i18n';
import { ICustomStreamDestination } from '../../../services/settings/streaming';
import { EPlatformCallResult, getPlatformService, TPlatform } from '../../../services/platforms';
import cloneDeep from 'lodash/cloneDeep';
import namingHelpers from '../../../util/NamingHelpers';
import { Services } from '../../service-provider';
import { ObsGenericSettingsForm, ObsSettingsSection } from './ObsSettings';
import styles from './Stream.m.less';
import cx from 'classnames';
import { Button, message } from 'antd';
import PlatformLogo from '../../shared/PlatformLogo';
import { initStore, useController } from '../../hooks/zustand';
import UltraIcon from 'components-react/shared/UltraIcon';
import ButtonHighlighted from 'components-react/shared/ButtonHighlighted';
import { useVuex } from 'components-react/hooks';
import Translate from 'components-react/shared/Translate';
import * as remote from '@electron/remote';
import { InstagramEditStreamInfo } from '../go-live/platforms/InstagramEditStreamInfo';
import { IInstagramStartStreamOptions } from 'services/platforms/instagram';
import { metadata } from 'components-react/shared/inputs/metadata';
import FormFactory, { TInputValue } from 'components-react/shared/inputs/FormFactory';
import { ListInput, TextInput } from 'components-react/shared/inputs';
import Form from 'components-react/shared/inputs/Form';
import { useRealmObject } from 'components-react/hooks/realm';
import { useSubscription } from 'components-react/hooks/useSubscription';
import AddDestinationButton from 'components-react/shared/AddDestinationButton';
import Tooltip from 'components-react/shared/Tooltip';
import ConnectButton from 'components-react/shared/ConnectButton';
import { Observable } from 'rxjs';
import debounce from 'lodash/debounce';
import { IIngestServer } from 'services/restream';

function censorWord(str: string) {
  if (str.length < 3) return str;
  return str[0] + '*'.repeat(str.length - 2) + str.slice(-1);
}

function censorEmail(str: string) {
  const parts = str.split('@');
  return censorWord(parts[0]) + '@' + censorWord(parts[1]);
}

class StreamSettingsController {
  store = initStore({
    // false = edit mode off
    // true = add custom destination mode
    // number = edit custom destination mode where number is the index of the destination
    editCustomDestMode: false as boolean | number,

    // form data
    customDestForm: {
      name: '',
      url: '',
      streamKey: '',
      enabled: false,
    } as ICustomStreamDestination,
  });

  private get streamSettingsService() {
    return Services.StreamSettingsService;
  }
  private get streamingService() {
    return Services.StreamingService;
  }
  private get magicLinkService() {
    return Services.MagicLinkService;
  }

  editCustomDest(ind: number) {
    this.store.setState(s => {
      s.customDestForm = cloneDeep(this.customDestinations[ind]);
      s.editCustomDestMode = ind;
    });
  }

  addCustomDest(linkToPrime: boolean = false) {
    if (linkToPrime) {
      this.magicLinkService.actions.linkToPrime('slobs-multistream');
      return;
    }
    const name: string = this.suggestCustomDestName();
    this.store.setState(s => {
      s.customDestForm = {
        name,
        streamKey: '',
        url: '',
        enabled: false,
      };
      s.editCustomDestMode = true;
    });
  }

  removeCustomDest(ind: number) {
    const destinations = cloneDeep(this.customDestinations);
    destinations.splice(ind, 1);
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
  }

  stopEditing() {
    this.store.update('editCustomDestMode', false);
  }

  updateCustomDestForm(updatedFields: Partial<ICustomStreamDestination>) {
    this.store.setState(s => {
      s.customDestForm = { ...s.customDestForm, ...updatedFields };
    });
  }

  private fixUrl() {
    // add "/" to the end of url string
    this.store.setState(s => {
      if (
        s.customDestForm.streamKey &&
        s.customDestForm.url.charAt(s.customDestForm.url.length - 1) !== '/'
      ) {
        s.customDestForm.url += '/';
      }
    });
  }

  get formValues() {
    return {
      url: this.store.customDestForm.url,
      streamKey: this.store.customDestForm.streamKey || '',
      name: this.store.customDestForm.name,
    };
  }

  get streamingView() {
    return this.streamingService.views;
  }

  get customDestinations() {
    return this.streamingView.savedSettings.customDestinations;
  }

  async saveCustomDest() {
    if (!this.store.customDestForm.url.includes('?')) {
      // if the url contains parameters, don't add a trailing /
      this.fixUrl();
    }

    const destinations = cloneDeep(this.customDestinations);
    const isUpdateMode = typeof this.store.editCustomDestMode === 'number';
    if (isUpdateMode) {
      const ind = this.store.editCustomDestMode as number;
      // preserve destination display setting or set to horizontal by default
      const display = destinations[ind]?.display ?? 'horizontal';
      destinations.splice(ind, 1, { ...this.store.customDestForm, display });
    } else {
      // set display to horizontal by default
      destinations.push({ ...this.store.customDestForm, display: 'horizontal' });
    }
    this.streamSettingsService.setGoLiveSettings({ customDestinations: destinations });
    this.stopEditing();
  }

  private suggestCustomDestName() {
    const destinations = this.customDestinations;
    return namingHelpers.suggestName($t('Destination'), (name: string) =>
      destinations.find(dest => dest.name === name),
    );
  }
}

export const StreamSettingsCtx = React.createContext<StreamSettingsController | null>(null);

function useStreamSettings() {
  return useController(StreamSettingsCtx);
}

/**
 * A root component for StreamSettings
 */
export function StreamSettings() {
  const controller = useMemo(() => new StreamSettingsController(), []);
  const { StreamingService, StreamSettingsService, UserService, DualOutputService } = Services;

  const {
    canEditSettings,
    protectedModeEnabled,
    needToShowWarning,
    platforms,
    isPrime,
    isLoggedIn,
    isCustomIngestDualOutputEligible,
    dualOutputMode,
    customIngestVertical,
  } = useVuex(() => ({
    canEditSettings: !StreamingService.views.isStreaming,
    protectedModeEnabled: StreamSettingsService.protectedModeEnabled,
    needToShowWarning: UserService.isLoggedIn && !StreamSettingsService.protectedModeEnabled,
    platforms: StreamingService.views.allPlatforms,
    isPrime: UserService.views.isPrime,
    isLoggedIn: UserService.isLoggedIn,
    isCustomIngestDualOutputEligible: StreamSettingsService.views.isCustomIngestDualOutputEligible,
    dualOutputMode: DualOutputService.views.dualOutputMode,
    customIngestVertical: StreamSettingsService.state.customIngestVertical,
  }));

  // Show a message when the user has unlinked/linked their account on web
  useSubscription(
    UserService.refreshedLinkedAccounts as Observable<{ success: boolean; message: string }>,
    (res: { success: boolean; message: string }) => {
      const doShowMessage = () => {
        message.config({
          duration: 6,
          maxCount: 1,
        });

        if (res.success) {
          message.success(res.message);
        } else {
          message.error(res.message);
        }
      };

      /*
       * Since the settings window pops out anyways (presumably because of
       * using `message` make sure it is at least on the right page, as opposed
       * to in an infinite loading blank window state.
       */
      doShowMessage();
    },
  );

  const showDualOutputIngest = dualOutputMode && isCustomIngestDualOutputEligible;

  return (
    <StreamSettingsCtx.Provider value={controller}>
      <div className={styles.section}>
        {/* account info */}
        {protectedModeEnabled && (
          <div className={styles.protectedMode}>
            {!isPrime && (
              <AddDestinationButton
                type="header"
                onClick={() => Services.MagicLinkService.linkToPrime('slobs-stream-settings')}
              />
            )}
            <h2>{$t('Streamlabs ID')}</h2>
            <SLIDBlock />
            <div className={styles.streamHeaderWrapper}>
              <h2 style={{ flex: 1 }}>{$t('Stream Destinations')}</h2>
            </div>
            {platforms.map(platform => (
              <Platform key={platform} platform={platform} />
            ))}

            <CustomDestinationList />

            <IngestServerSetting disabled={!canEditSettings} />

            {canEditSettings && (
              <div>
                <Tooltip
                  title={
                    isPrime
                      ? $t(
                          'Stream to a custom ingest without linked platforms. Ultra supports a custom RTMP ingest for each Dual Output canvas.',
                        )
                      : 'Stream to a single custom ingest without any linked platforms. Add a custom destination to multistream to a custom RTMP.'
                  }
                  lightShadow
                  placement="topLeft"
                >
                  <a
                    className={styles.customDest}
                    onClick={() => StreamSettingsService.actions.enableCustomIngest()}
                    style={{ marginBottom: '10px' }}
                  >
                    {$t('Stream to custom ingest')}
                  </a>
                  <i
                    className="icon-information"
                    style={{ marginLeft: '7px', fontWeight: 'unset' }}
                  />
                </Tooltip>
              </div>
            )}
          </div>
        )}

        {/* WARNING messages */}
        {!canEditSettings && (
          <div className="section section--warning">
            {$t("You can not change these settings when you're live")}
          </div>
        )}
        {needToShowWarning && (
          <div className="section section--info">
            <b>{$t('Warning')}: </b>
            {isCustomIngestDualOutputEligible
              ? $t(
                  'Streaming to a custom ingest is advanced functionality. Dual Output supports a custom RTMP ingest for each canvas. Use recommended settings to stream to linked platforms.',
                )
              : $t(
                  'Streaming to a custom ingest is advanced functionality. Multistreaming is disabled while streaming to a custom ingest and some features may stop working as expected. Switch to recommended settings to multistream to a custom RTMP destination.',
                )}
            <br />
            <br />

            {canEditSettings && (
              <Button onClick={() => StreamSettingsService.actions.enableProtectedMode()}>
                {$t('Use recommended settings')}
              </Button>
            )}
          </div>
        )}

        {/* OBS settings */}
        {!protectedModeEnabled && canEditSettings && (
          <>
            {showDualOutputIngest && <h2>{$t('Horizontal Custom Ingest')}</h2>}
            <ObsGenericSettingsForm
              page="Stream"
              onChange={formData =>
                StreamSettingsService.actions.setCustomIngestObsSettings(formData)
              }
            />
            {showDualOutputIngest && (
              <ObsSettingsSection title={$t('Vertical Custom Ingest')}>
                <TextInput
                  name="customIngestVerticalServer"
                  label={$t('Server')}
                  value={customIngestVertical?.server ?? ''}
                  onChange={server =>
                    StreamSettingsService.actions.setCustomIngestVertical({ server })
                  }
                />
                <TextInput
                  name="customIngestVerticalKey"
                  label={$t('Stream Key')}
                  value={customIngestVertical?.key ?? ''}
                  onChange={key => StreamSettingsService.actions.setCustomIngestVertical({ key })}
                  isPassword
                />
              </ObsSettingsSection>
            )}
          </>
        )}

        {isLoggedIn && <AutoOptimizerSettings />}
      </div>
    </StreamSettingsCtx.Provider>
  );
}

function AutoOptimizerSettings() {
  const [resetting, setResetting] = useState(false);

  async function resetAutoOptimizer() {
    setResetting(true);
    try {
      const reset = await Services.AutoOptimizerService.actions.return.resetPromptState();
      if (!reset) {
        message.warning($t('Auto Optimizer is already in progress. Try again after it finishes.'));
        return;
      }
      message.success($t('Auto Optimizer can be offered the next time you go live.'));
    } catch (error: unknown) {
      message.error($t('Could not reset Auto Optimizer. Please try again.'));
    } finally {
      setResetting(false);
    }
  }

  return (
    <ObsSettingsSection title={$t('Auto Optimizer')} style={{ paddingBottom: 32 }}>
      <p>
        {$t(
          'Allow Auto Optimizer to be offered again the next time you go live. This does not change your current stream settings.',
        )}
      </p>
      <Button
        data-name="reset-auto-optimizer"
        loading={resetting}
        disabled={resetting}
        onClick={resetAutoOptimizer}
      >
        {$t('Run Auto Optimizer Again')}
      </Button>
    </ObsSettingsSection>
  );
}

// Sentinel for the "Automatic" option. The persisted value is '' (no override),
// but antd's Select won't display an option whose value is the empty string, so
// we map '' to this non-empty value for the dropdown only.
const AUTO_INGEST_SERVER = 'auto';

/**
 * Lets the user pick a preferred ingest server for multistream. A persisted
 * value of '' means "Automatic" — no override, so the backend-selected ingest
 * is used.
 */
function IngestServerSetting(p: { disabled?: boolean }) {
  const { RestreamService } = Services;
  const preferred = useRealmObject(RestreamService.preferences).preferredIngestServer;
  const [servers, setServers] = useState<IIngestServer[]>([]);

  useEffect(() => {
    let mounted = true;
    const fetchServers = debounce(() => {
      RestreamService.actions.return
        .fetchIngestServers()
        .then(res => {
          if (mounted) {
            setServers(res.servers);
          }
        })
        .catch(() => {
          console.error('Failed to fetch ingest servers');
          setServers([]);
        });
    }, 1000);

    fetchServers();

    return () => {
      fetchServers.cancel();
      mounted = false;
    };
  }, []);

  const options = [
    { value: AUTO_INGEST_SERVER, label: $t('Automatic (Recommended)') },
    ...servers.map(s => ({ value: s.name, label: s.name })),
  ];

  return (
    <div className={styles.section}>
      <h2>{$t('Preferred Multistream Ingest Server')}</h2>
      <Form layout="vertical">
        <ListInput
          nolabel
          options={options}
          value={preferred || AUTO_INGEST_SERVER}
          onChange={(value: string) =>
            RestreamService.actions.setPreferredIngestServer(
              value === AUTO_INGEST_SERVER ? '' : value,
            )
          }
          disabled={p.disabled}
        />
      </Form>
    </div>
  );
}

function SLIDBlock() {
  const { UserService, SettingsService } = Services;
  const { hasSLID, username } = useVuex(() => ({
    hasSLID: UserService.views.hasSLID,
    username: UserService.views.auth?.slid?.username,
  }));

  function openPasswordLink() {
    remote.shell.openExternal('https://id.streamlabs.com/security/password?companyId=streamlabs');
  }

  function openTwoFactorLink() {
    remote.shell.openExternal('https://id.streamlabs.com/security/tfa?companyId=streamlabs');
  }

  async function mergeSLID() {
    const resp = await UserService.actions.return.startSLMerge();
    if (resp !== EPlatformCallResult.Success) return;
    SettingsService.actions.showSettings('Stream');
  }

  return (
    <div className={cx('section flex', styles.targetCard, styles.section)}>
      <PlatformLogo className={styles.targetLogo} size="medium" platform="streamlabs" />

      <div className={styles.targetData}>
        {hasSLID && username ? (
          <b>{censorEmail(username)}</b>
        ) : (
          <Translate message={$t('slidConnectMessage')} />
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        {hasSLID ? (
          <>
            <a
              style={{ fontWeight: 400, marginRight: 10, textDecoration: 'underline' }}
              onClick={openPasswordLink}
            >
              {$t('Update Password')}
            </a>
            <a style={{ fontWeight: 400, textDecoration: 'underline' }} onClick={openTwoFactorLink}>
              {$t('Update Two-factor Auth')}
            </a>
          </>
        ) : (
          <Button type="primary" onClick={mergeSLID}>
            {$t('Setup')}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Renders a Platform placeholder
 */
function Platform(p: { platform: TPlatform }) {
  const platform = p.platform;
  const { UserService, StreamingService, InstagramService } = Services;

  const { instagramSettings, canEditSettings } = useVuex(() => ({
    instagramSettings: InstagramService.state.settings,
    canEditSettings: !StreamingService.views.isStreaming,
  }));

  const isMerged = StreamingService.views.isPlatformLinked(platform);
  const platformObj = UserService.state.auth!.platforms[platform];
  const username = platformObj?.username;
  const platformName = useMemo(() => getPlatformService(platform).displayName, []);
  const isPrimary = StreamingService.views.isPrimaryPlatform(platform);
  const shouldShowPrimaryBtn = isPrimary;
  const shouldShowConnectBtn = !isMerged && canEditSettings;
  const shouldShowUnlinkBtn = !isPrimary && isMerged && canEditSettings;

  function platformUnlink(platform: TPlatform) {
    getPlatformService(platform).unlink();
  }

  /*
   * TODO: don't really see much value in having Instagram text boxes here, since
   * user needs to re-enter stream key every time they go live anyways, makes code brittle,
   * but since we're adding it, might as well make other small changes to make it look better
   */
  const isInstagram = platform === 'instagram';
  const [showInstagramFields, setShowInstagramFields] = useState(isInstagram && isMerged);
  const shouldShowUsername = !isInstagram;

  useEffect(() => {
    if (isInstagram && isMerged) {
      setShowInstagramFields(true);
    }
  }, [isInstagram, isMerged]);

  const usernameOrBlank = shouldShowUsername ? (
    <>
      <br />
      {username}
      <br />
    </>
  ) : (
    ''
  );

  const instagramUnlink = () => {
    // 1. reset stream key and url after unlinking if the user chooses to re-link immediately
    updateInstagramSettings({ title: '', streamKey: '', streamUrl: '' });
    // 2. hide extra fields
    setShowInstagramFields(false);
    // 3. unlink platform
    platformUnlink(platform);
  };

  const updateInstagramSettings = (newSettings: IInstagramStartStreamOptions) => {
    InstagramService.actions.updateSettings(newSettings);
  };

  const ExtraFieldsSection = () => {
    if (isInstagram && showInstagramFields) {
      return (
        <div className={cx(styles.extraFieldsSection)}>
          <InstagramEditStreamInfo
            onChange={updateInstagramSettings}
            value={instagramSettings}
            layoutMode="singlePlatform"
            isStreamSettingsWindow
          />
        </div>
      );
    }
    return null;
  };

  return (
    <div className={cx('section', styles.section)}>
      <div className={styles.targetCard}>
        <PlatformLogo
          className={cx(styles.targetLogo, {
            [styles.youtube]: platform === 'youtube',
            [styles.twitter]: platform === 'twitter',
          })}
          size={36}
          platform={platform}
        />

        <div className={styles.targetData}>
          <span className={styles.targetType}>{platformName}</span>
          {isMerged ? (
            <span className={styles.targetName}>{usernameOrBlank}</span>
          ) : (
            <>
              <br />
              <span className={styles.targetName} style={{ opacity: '0.5' }}>
                {$t('unlinked')}
              </span>
              <br />
            </>
          )}
        </div>

        <div style={{ marginLeft: 'auto' }}>
          {shouldShowConnectBtn && <ConnectButton platform={platform} />}
          {shouldShowUnlinkBtn && (
            <Button
              data-name={`${platform}Unlink`}
              danger
              onClick={() => (isInstagram ? instagramUnlink() : platformUnlink(platform))}
            >
              {$t('Unlink')}
            </Button>
          )}
          {shouldShowPrimaryBtn && (
            <Tooltip
              lightShadow
              title={$t(
                'You cannot unlink the platform you used to sign in to Streamlabs Desktop. If you want to unlink this platform, please sign in with a different platform.',
              )}
            >
              <Button disabled={true} type="primary">
                {$t('Logged in')}
              </Button>
            </Tooltip>
          )}
        </div>
      </div>

      <ExtraFieldsSection />
    </div>
  );
}

/**
 * Renders a custom destinations list
 */
function CustomDestinationList() {
  const { addCustomDest, store } = useStreamSettings();

  const editCustomDestMode = store.useState(s => s.editCustomDestMode);
  const { isPrime, customDestinations } = useVuex(() => ({
    isPrime: Services.UserService.isPrime,
    customDestinations: Services.StreamingService.views.savedSettings.customDestinations,
  }));

  const destinations = customDestinations;
  const isEditMode = editCustomDestMode !== false;
  const shouldShowAddForm = editCustomDestMode === true;
  const canAddMoreDestinations = destinations.length < 5;
  const shouldShowPrimeLabel = !isPrime && destinations.length > 0;

  return (
    <div className={styles.customDestinations}>
      <div className={styles.targetCardsWrapper}>
        {destinations.map((dest, ind) => (
          <CustomDestination key={ind} ind={ind} destination={dest} />
        ))}
      </div>
      {!isEditMode && canAddMoreDestinations && (
        <a className={styles.addDestinationBtn} onClick={() => addCustomDest(shouldShowPrimeLabel)}>
          <i className={cx('fa fa-plus', styles.plus)} />
          <span>{$t('Add Custom Destination')}</span>

          {shouldShowPrimeLabel ? (
            <ButtonHighlighted
              name="customDestUltraBtn"
              onClick={() => addCustomDest(true)}
              filled
              text={$t('Ultra')}
              icon={<UltraIcon type="simple" />}
              className={styles.ultraText}
            />
          ) : (
            <div className={styles.ultra} />
          )}
        </a>
      )}
      {!canAddMoreDestinations && <p>{$t('Maximum custom destinations has been added')}</p>}
      {shouldShowAddForm && <CustomDestForm />}
    </div>
  );
}

/**
 * Renders a single custom destination
 */
function CustomDestination(p: { destination: ICustomStreamDestination; ind: number }) {
  const { removeCustomDest, editCustomDest, store } = useStreamSettings();
  const editCustomDestMode = store.useState(s => s.editCustomDestMode);
  const isEditMode = editCustomDestMode === p.ind;
  return (
    <div className={cx('section', 'flex--column', styles.section)}>
      <div className={styles.targetCard}>
        <i className={cx(styles.targetLogo, 'fa fa-globe')} />

        <div className={cx({ [styles.targetData]: isEditMode })}>
          <span className={styles.targetType}>{p.destination.name}</span> <br />
          <span className={styles.targetName}>{p.destination.url}</span>
          <br />
        </div>

        <div style={{ marginLeft: 'auto' }}>
          {!isEditMode && (
            <div>
              <i
                className={cx('fa fa-trash', styles.actionIcon)}
                onClick={() => removeCustomDest(p.ind)}
              />
              <i
                className={cx('fa fa-pen', styles.actionIcon)}
                onClick={() => editCustomDest(p.ind)}
              />
            </div>
          )}
        </div>
      </div>
      {isEditMode && <CustomDestForm />}
    </div>
  );
}

/**
 * Renders an ADD/EDIT form for the custom destination
 */
function CustomDestForm() {
  const { saveCustomDest, stopEditing, updateCustomDestForm, store } = useStreamSettings();
  const customDestForm = store.useState(s => s.customDestForm);
  const formValues = {
    url: customDestForm.url,
    streamKey: customDestForm.streamKey || '',
    name: customDestForm.name,
  };

  const urlValidator = {
    message: $t(
      'Please connect platforms directly from Streamlabs Desktop instead of adding Streamlabs Multistream as a custom destination',
    ),
    pattern: /^(?!.*streamlabs\.com).*/,
  };

  const meta = {
    name: metadata.text({ label: $t('Name'), required: true }),
    url: metadata.text({
      label: 'URL',
      rules: [urlValidator, { required: true }],
    }),
    streamKey: metadata.text({ label: $t('Stream Key'), isPassword: true }),
  };

  function editField(key: string) {
    return (value: TInputValue) => {
      updateCustomDestForm({ [key]: value });
    };
  }

  return (
    <FormFactory
      metadata={meta}
      values={formValues}
      name="customDestForm"
      onChange={editField}
      onSubmit={saveCustomDest}
      onCancel={stopEditing}
    />
  );
}
