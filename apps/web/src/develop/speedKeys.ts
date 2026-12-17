/**
 * Speed edit's keys in the module panel (roadmap 2.6): a slider a key drives shows it,
 * left of its value, on the instance the key would drive (`resolveSpeedTarget`).
 * `ModulePanel` provides the keys, each module block its instance id, and a slider tagged
 * with its `speedTarget` reads both.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import {
  type KeyLayout,
  type SpeedTargetId,
  detectLayout,
  layoutDetected,
  speedEditSettings,
  speedKeyOf,
  subscribeSpeedEdit,
} from './speedEdit.ts';

/** Key labels, by `speedKeyOf(instance id, target)`. */
export const SpeedKeysContext = createContext<Readonly<Record<string, string>>>({});

/** The instance whose controls these are (`Module`'s block). */
export const SpeedInstanceContext = createContext<string | null>(null);

/** The key that drives `target` on this block's instance, if one does. */
export function useSpeedKey(target: SpeedTargetId | undefined): string | undefined {
  const keys = useContext(SpeedKeysContext);
  const instance = useContext(SpeedInstanceContext);
  return target && instance !== null ? keys[speedKeyOf(instance, target)] : undefined;
}

/**
 * The layout the keys are named by: the browser's once it has told it (`detectable` says
 * whether it can: null until it has answered).
 */
export function useKeyLayout(): { layout: KeyLayout; detectable: boolean | null } {
  const { layout } = useSyncExternalStore(subscribeSpeedEdit, speedEditSettings);
  const [detectable, setDetectable] = useState<boolean | null>(layoutDetected() || null);
  useEffect(() => {
    let live = true;
    void detectLayout().then((ok) => live && setDetectable(ok));
    return () => {
      live = false;
    };
  }, []);
  return { layout, detectable };
}
