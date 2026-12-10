import { createContext, useContext, type Dispatch } from 'react';
import type { Action, State } from './state';

export const Ctx = createContext<{ state: State; dispatch: Dispatch<Action> } | null>(null);

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error('missing context');
  return c;
}
