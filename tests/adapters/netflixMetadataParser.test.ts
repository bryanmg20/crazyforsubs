import { describe, expect, it } from 'vitest';
import {
  extractEpisodeFromVideoMetadata,
  indexAllEpisodesFromMetadata,
} from '../../src/adapters/netflix/netflixMetadataParser';

const METADATA_JSON = {
  version: '2.1',
  video: {
    id: 70153404,
    title: 'Friends',
    type: 'show',
    seasons: [
      {
        seq: 1,
        title: 'Season 1',
        episodes: [
          { id: 70273997, seq: 1, title: 'The One Where Monica Gets a Roommate' },
          { id: 70273998, seq: 2, title: 'The One With the Sonogram at the End' },
        ],
      },
      {
        seq: 2,
        title: 'Season 2',
        episodes: [
          { id: 70274021, seq: 7, title: 'The One Where Ross Finds Out' },
        ],
      },
    ],
  },
};

describe('netflixMetadataParser', () => {
  it('extracts episode metadata from a Netflix /metadata JSON payload', () => {
    expect(extractEpisodeFromVideoMetadata(METADATA_JSON, '70274021')).toEqual({
      videoId: '70274021',
      showTitle: 'Friends',
      season: 2,
      episode: 7,
      episodeTitle: 'The One Where Ross Finds Out',
    });

    expect(extractEpisodeFromVideoMetadata(METADATA_JSON, '99999999')).toBeNull();
  });

  it('unwraps Cadmium playerApp.getState().videoPlayer.videoMetadata wrappers', () => {
    const withUnderscoreVideo = {
      '70153404': {
        _video: METADATA_JSON.video,
      },
    };
    expect(extractEpisodeFromVideoMetadata(withUnderscoreVideo, '70273998')).toEqual({
      videoId: '70273998',
      showTitle: 'Friends',
      season: 1,
      episode: 2,
      episodeTitle: 'The One With the Sonogram at the End',
    });

    const withMetadataObject = {
      '70273997': {
        _metadataObject: METADATA_JSON,
      },
    };
    expect(extractEpisodeFromVideoMetadata(withMetadataObject, '70273997')).toEqual({
      videoId: '70273997',
      showTitle: 'Friends',
      season: 1,
      episode: 1,
      episodeTitle: 'The One Where Monica Gets a Roommate',
    });

    const withUnderscoreMetadata = {
      '70273997': {
        _metadata: METADATA_JSON,
      },
    };
    expect(extractEpisodeFromVideoMetadata(withUnderscoreMetadata, '70273997')).toEqual({
      videoId: '70273997',
      showTitle: 'Friends',
      season: 1,
      episode: 1,
      episodeTitle: 'The One Where Monica Gets a Roommate',
    });

    const withGetVideo = {
      '70274021': {
        getVideo: () => METADATA_JSON.video,
      },
    };
    expect(extractEpisodeFromVideoMetadata(withGetVideo, '70274021')).toEqual({
      videoId: '70274021',
      showTitle: 'Friends',
      season: 2,
      episode: 7,
      episodeTitle: 'The One Where Ross Finds Out',
    });
  });

  it('handles non-Friends shows and malformed/missing inputs safely', () => {
    const officePayload = {
      video: {
        id: 70136120,
        title: 'The Office',
        seasons: [{ seq: 1, episodes: [{ id: 800001, seq: 1, title: 'Pilot' }] }],
      },
    };
    expect(extractEpisodeFromVideoMetadata(officePayload, '800001')).toEqual({
      videoId: '800001',
      showTitle: 'The Office',
      season: 1,
      episode: 1,
      episodeTitle: 'Pilot',
    });

    expect(extractEpisodeFromVideoMetadata(null, '70273997')).toBeNull();
    expect(extractEpisodeFromVideoMetadata({}, '')).toBeNull();
    expect(extractEpisodeFromVideoMetadata({ foo: 'bar' }, '123')).toBeNull();
  });

  it('indexes all episodes from a /metadata payload for fast lookup', () => {
    const indexed = indexAllEpisodesFromMetadata(METADATA_JSON);
    expect(indexed).toHaveLength(3);
    expect(indexed[2]).toEqual({
      videoId: '70274021',
      showTitle: 'Friends',
      season: 2,
      episode: 7,
      episodeTitle: 'The One Where Ross Finds Out',
    });
  });

  it('prefers _metadataObject over Cadmium wrapper _video: {_metadata, _season, _video, _nextEpisode}', () => {
    const realCadmiumVideoMetadata = {
      '70274115': {
        _metadataObject: {
          video: {
            id: 70153404,
            title: 'Friends',
            seasons: [
              {
                seq: 5,
                episodes: [
                  { id: 70274115, seq: 14, title: 'The One Where Everybody Finds Out' },
                ],
              },
            ],
          },
        },
        _video: {
          _metadata: {},
          _season: {},
          _video: { id: 70274115, seq: 14, title: 'The One Where Everybody Finds Out' },
          _nextEpisode: {},
        },
        _seasons: [],
      },
    };

    expect(extractEpisodeFromVideoMetadata(realCadmiumVideoMetadata, '70274115')).toEqual({
      videoId: '70274115',
      showTitle: 'Friends',
      season: 5,
      episode: 14,
      episodeTitle: 'The One Where Everybody Finds Out',
    });
  });

  it('extracts episode from nested Cadmium _video wrapper when _metadataObject is absent', () => {
    const nestedOnly = {
      '70274115': {
        _video: {
          _metadata: {
            _metadataObject: {
              video: { id: 70153404, title: 'Friends' },
            },
          },
          _season: {
            _season: { seq: 5 },
          },
          _video: {
            id: 70274115,
            seq: 14,
            title: 'The One Where Everybody Finds Out',
          },
          _nextEpisode: {},
        },
      },
    };

    expect(extractEpisodeFromVideoMetadata(nestedOnly, '70274115')).toEqual({
      videoId: '70274115',
      showTitle: 'Friends',
      season: 5,
      episode: 14,
      episodeTitle: 'The One Where Everybody Finds Out',
    });
  });
});
