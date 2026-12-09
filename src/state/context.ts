import { createContext, useContext } from 'react';
import type { SeedStore } from './SeedStore';

export const StoreContext = createContext<SeedStore | null>(null);

export function useStore(): SeedStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error('SeedStore 未注入');
  return store;
}
