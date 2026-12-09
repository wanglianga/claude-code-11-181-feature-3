import { useSyncExternalStore } from 'react';
import type { SeedStore } from './SeedStore';
import type { EngineState } from '../core/engine';

export function useEngineState(store: SeedStore): EngineState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
