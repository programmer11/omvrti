/**
 * App-wide session: API client, auth token, current user, API URL.
 *
 * Debugging notes:
 * - The API URL defaults to EXPO_PUBLIC_API_URL (or http://localhost:4000) and can be
 *   changed at runtime from the Debug tab (saved on the device). That helps when testing
 *   on a phone, where "localhost" means the phone itself.
 * - Every request is recorded in `api.requestLog` (see the Debug tab). `logVersion`
 *   bumps on each request so the Debug tab re-renders live.
 * - In development each request is also console.logged; open the browser DevTools console.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createApiClient, type ApiClient, type User } from '@omvrti/shared';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

const KEYS = { token: 'omvrti.token', user: 'omvrti.user', apiUrl: 'omvrti.apiUrl' };

export const DEFAULT_API_URL =
  process.env.EXPO_PUBLIC_API_URL ??
  // Android emulator reaches the host machine via 10.0.2.2
  (Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000');

interface SessionValue {
  ready: boolean;
  api: ApiClient;
  apiUrl: string;
  setApiUrl: (url: string | null) => Promise<void>;
  token: string | null;
  user: User | null;
  signIn: (token: string, user: User) => Promise<void>;
  signOut: () => Promise<void>;
  logVersion: number;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [apiUrl, setApiUrlState] = useState(DEFAULT_API_URL);
  const [logVersion, setLogVersion] = useState(0);
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;

  const signOut = useCallback(async () => {
    setToken(null);
    setUser(null);
    await AsyncStorage.multiRemove([KEYS.token, KEYS.user]);
  }, []);

  const api = useMemo(
    () =>
      createApiClient({
        baseUrl: apiUrl,
        getToken: () => tokenRef.current,
        onUnauthorized: () => {
          if (tokenRef.current) {
            console.warn('[omvrti] 401 from API: session expired or invalid, signing out');
            signOut();
          }
        },
        onLog: (e) => {
          if (__DEV__) {
            const line = `[api] ${e.method} ${e.path} → ${e.status} ${e.durationMs}ms${e.requestId ? ` req=${e.requestId}` : ''}`;
            e.error ? console.warn(line, e.error) : console.log(line);
          }
          setLogVersion((v) => v + 1);
        },
      }),
    [apiUrl, signOut],
  );

  // Restore session on launch
  useEffect(() => {
    (async () => {
      try {
        const [[, t], [, u], [, url]] = await AsyncStorage.multiGet([KEYS.token, KEYS.user, KEYS.apiUrl]);
        if (url) setApiUrlState(url);
        if (t && u) {
          setToken(t);
          setUser(JSON.parse(u));
        }
      } catch (err) {
        console.warn('[omvrti] Failed to restore session', err);
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const value: SessionValue = {
    ready,
    api,
    apiUrl,
    token,
    user,
    logVersion,
    async setApiUrl(url) {
      const next = url?.trim().replace(/\/$/, '') || DEFAULT_API_URL;
      setApiUrlState(next);
      if (url) await AsyncStorage.setItem(KEYS.apiUrl, next);
      else await AsyncStorage.removeItem(KEYS.apiUrl);
    },
    async signIn(t, u) {
      setToken(t);
      setUser(u);
      await AsyncStorage.multiSet([
        [KEYS.token, t],
        [KEYS.user, JSON.stringify(u)],
      ]);
    },
    signOut,
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside <SessionProvider>');
  return ctx;
}
