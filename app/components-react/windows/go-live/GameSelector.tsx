import React, { useEffect, useRef } from 'react';
import {
  getPlatformService,
  IGame,
  IPlatformCapabilityGame,
  TPlatform,
} from '../../../services/platforms';
import { ListInput, TInputLayout, TSlobsInputProps } from '../../shared/inputs';
import { $t } from '../../../services/i18n';
import { IListOption } from '../../shared/inputs/ListInput';
import { Services } from '../../service-provider';
import { injectState, useModule } from 'slap';
import { CaretDownOutlined, CaretUpOutlined } from '@ant-design/icons';

type TProps = TSlobsInputProps<
  {
    platform: TPlatform;
    layout?: TInputLayout;
    description?: string | React.ReactNode;
    onGameSelect?: (game: { id: string; name: string }) => void;
  },
  string
>;

export default function GameSelector(p: TProps) {
  const { platform } = p;
  const platformService = (getPlatformService(platform) as unknown) as IPlatformCapabilityGame;
  let selectedGameId = platformService.state.settings.game;
  let selectedGameName = selectedGameId;

  const isTwitch = platform === 'twitch';
  const isTikTok = platform === 'tiktok';
  const isKick = platform === 'kick';
  const isTwitter = platform === 'twitter';

  switch (platform) {
    case 'twitter':
      selectedGameName = Services.TwitterPlatformService.state.gameName || selectedGameId;
      break;
    case 'twitch':
      selectedGameName = Services.TwitchService.state.settings.game;
      selectedGameId = Services.TwitchService.state.settings.gameId;
      break;
    case 'tiktok':
      selectedGameName = Services.TikTokService.state.gameName;
      break;
    case 'kick':
      selectedGameName = Services.KickService.state.gameName;
      break;
  }

  const { isSearching, setIsSearching, games, setGames } = useModule(() => {
    const selectedGameOptions =
      isTikTok && selectedGameId.toLowerCase() !== Services.TikTokService.defaultGame.id
        ? [
            { label: selectedGameName, value: selectedGameId },
            {
              label: Services.TikTokService.defaultGame.name,
              value: Services.TikTokService.defaultGame.id,
            },
          ]
        : [{ label: selectedGameName, value: selectedGameId }];

    return {
      state: injectState({
        isSearching: false,
        games: selectedGameId ? selectedGameOptions : ([] as IListOption<string>[]),
      }),
    };
  });

  const hasSearched = useRef(false);

  function fetchGames(query: string): Promise<IGame[]> {
    // For X, await the action to prevent race conditions with the search results
    if (isTwitter) return Services.TwitterPlatformService.actions.return.searchGames(query);
    return platformService.searchGames(query);
  }

  useEffect(() => {
    loadImageForSelectedGame();
    // X lists its default categories before anything is typed
    // Only run this once to pull the list of categories to display initially
    if (isTwitter) onSearch('');
  }, []);

  async function loadImageForSelectedGame() {
    // game images available for Twitch and Kick only
    if (!['twitch', 'kick'].includes(platform)) return;
    if (!selectedGameName) return;
    // Twitch api can return multiple games with the same name, so we have to find the one with the matching id
    const game = await platformService.fetchGame(isTwitch ? selectedGameId : selectedGameName);
    if (!game || game.name !== selectedGameName) return;
    // Don't overwrite search results if the user has already searched
    if (hasSearched.current) return;
    setGames(
      games.map(opt => (opt.value === selectedGameId ? { ...opt, image: game.image } : opt)),
    );
  }

  async function onSearch(searchString: string) {
    if (searchString.length < 2 && platform !== 'tiktok' && !isTwitter) return;
    hasSearched.current = true;
    const games =
      (await fetchGames(searchString))?.map(g => ({
        value: ['tiktok', 'kick', 'twitch', 'twitter'].includes(platform) ? g.id : g.name,
        label: g.name,
        image: g?.image,
      })) ?? [];

    setGames(games);
    setIsSearching(false);
  }

  function onBeforeSearchHandler(searchString: string) {
    if (searchString.length < 2) return;
    setIsSearching(true);
  }

  function onSelect(value: string, label: string) {
    // Category names are not unique; resolve the option by the selected value.
    const game = games.find(game => game.value === value);

    if (isTikTok) {
      // TikTok's API requires the category id, but this component renders the name,
      // so the service has to track both
      Services.TikTokService.actions.setGameInfo({
        gameId: game?.value ?? '',
        gameName: game?.label ?? label,
      });
    }

    if (isTwitch) {
      // Because Twitch's API requires the game id but highlighter requires the name, we have
      // to track both to update the Twitch API separately
      Services.TwitchService.actions.setGameInfo({
        gameId: game?.value ?? '',
        gameName: game?.label ?? '',
      });
    }

    if (isKick) {
      // Kick's API requires the category id, but this component renders the name,
      // so the service has to track both
      Services.KickService.actions.setGameInfo({
        gameId: game?.value ?? '',
        gameName: game?.label ?? '',
      });
    }

    if (isTwitter) {
      // X's API requires the category id, but this component renders the name,
      // so the service has to track both
      Services.TwitterPlatformService.actions.setGameInfo({
        gameId: game?.value ?? '',
        gameName: game?.label ?? '',
      });
    }

    if (!game) return;
    p.onGameSelect?.({ id: game.value, name: game.label });
    setGames([game]);
  }

  // X's category is optional, so clearing it resets the service and brings the default list back
  async function resetX() {
    // Reset the X category to its default state to show all options
    await Services.TwitterPlatformService.actions.return.setGameInfo({ gameId: '', gameName: '' });
    onSearch('');
  }

  const label = {
    twitch: $t('Twitch Category'),
    facebook: $t('Facebook Game'),
    tiktok: $t('TikTok Category'),
    kick: $t('Kick Category'),
    twitter: $t('X (Twitter) Category'),
  }[platform as string];

  const filterOption = (input: string, option?: { label: string; value: string }) => {
    if (isTikTok) {
      return (
        option?.label === 'Other' ||
        (option?.label ?? '').toLowerCase().includes(input.toLowerCase())
      );
    }

    return (option?.label ?? '').toLowerCase().includes(input.toLowerCase());
  };

  return (
    <ListInput
      label={label}
      name={`${p.platform}Game`}
      value={selectedGameId}
      extra={p.extra}
      onChange={value => {
        p.onChange?.(value);
        if (isTwitter && !value) resetX();
      }}
      placeholder={$t('Start typing to search')}
      options={games}
      showSearch
      onSearch={onSearch}
      onSelect={(value, option) => {
        onSelect(value, typeof option.label === 'string' ? option.label : '');
      }}
      filterOption={filterOption}
      debounce={500}
      required={isTwitch || isKick}
      hasImage={isTwitch || isKick}
      onBeforeSearch={onBeforeSearchHandler}
      imageSize={platformService.gameImageSize}
      loading={isSearching}
      notFoundContent={isSearching ? $t('Searching...') : $t('No matching game(s) found.')}
      allowClear
      layout={p.layout}
      size="large"
      style={p.style}
      suffixIcon={isSearching ? <CaretUpOutlined /> : <CaretDownOutlined />}
      description={p.description}
    />
  );
}
