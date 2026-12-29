import { storage } from 'wxt/utils/storage';
import { DEFAULT_SETTINGS, type Settings } from './messages';

export const settingsItem = storage.defineItem<Settings>('local:settings', {
  fallback: DEFAULT_SETTINGS,
});

/** videoId → semitones. Only non-zero values are stored. */
export const perVideoItem = storage.defineItem<Record<string, number>>('local:perVideo', {
  fallback: {},
});

const MAX_REMEMBERED_VIDEOS = 500;

export async function rememberForVideo(videoId: string, semitones: number): Promise<void> {
  const map = { ...(await perVideoItem.getValue()) };
  delete map[videoId]; // re-insert so the most recent entry is last
  if (semitones !== 0) map[videoId] = semitones;
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED_VIDEOS))) delete map[k];
  await perVideoItem.setValue(map);
}
