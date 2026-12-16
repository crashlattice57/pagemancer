import { clearIndex } from './source-index.ts';
import { keepToken, post } from './api.ts';
import { getState, setState } from './store.ts';

export async function signOut(): Promise<void> {
  try {
    await post('logout');
  } catch {
    /* signed out locally either way */
  }
  clearIndex();
  keepToken(null);
  const b = getState().boot;
  if (b) setState({ boot: { ...b, user: null }, site: null });
  location.hash = '/';
}
