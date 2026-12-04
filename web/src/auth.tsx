import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, post, getLastApiActivity } from './api';

export interface User {
  id: number;
  username: string;
  full_name: string;
  role: 'admin' | 'pharmacist' | 'technician' | 'auditor';
  credentials: string | null;
  site_ids: number[];
  must_change_password: boolean;
}
export interface Site {
  id: number;
  name: string;
  city: string | null;
  state: string | null;
  require_pharmacist_verification: number;
  min_days_to_expiry: number;
}

interface AuthState {
  user: User | null;
  sites: Site[];
  siteId: number | null; // null = all my sites
  setSiteId: (id: number | null) => void;
  site: Site | null;
  loading: boolean;
  login: (u: string, p: string) => Promise<void>;
  logout: (reason?: string) => Promise<void>;
  can: (perm: string) => boolean;
  idleMinutes: number;
  notice: string | null;
  /** Seconds until automatic sign-out, while the warning is showing; otherwise null. */
  idleLeft: number | null;
  stayActive: () => Promise<void>;
  refresh: () => Promise<void>;
}

/** How long before automatic sign-out the warning appears. */
export const IDLE_WARNING_SECONDS = 120;

const Ctx = createContext<AuthState>(null as unknown as AuthState);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [perms, setPerms] = useState<Record<string, string[]>>({});
  const [idleMinutes, setIdle] = useState(15);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [siteId, setSiteIdState] = useState<number | null>(() => {
    const v = localStorage.getItem('ms_site');
    return v ? Number(v) : null;
  });
  const setSiteId = (id: number | null) => {
    setSiteIdState(id);
    if (id) localStorage.setItem('ms_site', String(id));
    else localStorage.removeItem('ms_site');
  };

  const refresh = useCallback(async () => {
    try {
      const me = await api<{ user: User; sites: Site[]; idle_timeout_minutes: number }>('/api/auth/me');
      setUser(me.user);
      setSites(me.sites);
      setIdle(me.idle_timeout_minutes);
      // Until a forced password change is done, the server refuses everything else.
      if (me.user.must_change_password) return;
      const meta = await api<{ permissions: Record<string, string[]> }>('/api/meta');
      setPerms(meta.permissions);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    // Only tell the user their session ended if they were signed in: no false alarm on a first visit.
    const onUnauth = () => {
      setUser((was) => {
        if (was) setNotice('Your session ended. Anything you had not saved was not kept. Please sign in again.');
        return null;
      });
    };
    window.addEventListener('medisave:unauthorized', onUnauth);
    return () => window.removeEventListener('medisave:unauthorized', onUnauth);
  }, [refresh]);

  // Keep the selected site valid for this user.
  useEffect(() => {
    if (siteId && sites.length && !sites.some((s) => s.id === siteId)) setSiteId(null);
    if (!siteId && sites.length === 1) setSiteId(sites[0].id);
  }, [sites, siteId]);

  // Idle timeout (21 CFR 11.300 / HIPAA-style automatic logoff), mirrored from the server.
  // Human factors (FDA HFE guidance, Table B.1): warn before signing out, and say plainly
  // afterwards that the session timed out and that unsaved entries were not kept.
  const [idleLeft, setIdleLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!user) {
      setIdleLeft(null);
      return;
    }
    const t = setInterval(() => {
      const left = Math.ceil((idleMinutes * 60_000 - (Date.now() - getLastApiActivity())) / 1000);
      if (left <= 0) {
        setUser(null);
        setIdleLeft(null);
        setNotice(`You were signed out after ${idleMinutes} minutes without activity. Anything you had not saved was not kept: please check your last step.`);
      } else setIdleLeft(left <= IDLE_WARNING_SECONDS ? left : null);
    }, 1000);
    return () => clearInterval(t);
  }, [user, idleMinutes]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      sites,
      siteId,
      setSiteId,
      site: sites.find((s) => s.id === siteId) ?? null,
      loading,
      idleMinutes,
      notice,
      idleLeft,
      stayActive: async () => {
        await api('/api/auth/me');
        setIdleLeft(null);
      },
      refresh,
      login: async (username, password) => {
        await post('/api/auth/login', { username, password });
        setNotice(null);
        setLoading(true);
        await refresh();
      },
      logout: async (reason) => {
        try {
          await post('/api/auth/logout');
        } catch {
          /* already gone */
        }
        setUser(null);
        setNotice(reason ?? null);
      },
      can: (perm) => !!user && (perms[perm] ?? []).includes(user.role),
    }),
    [user, sites, siteId, loading, idleMinutes, notice, idleLeft, perms, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Query-string fragment for the selected site. */
export function useSiteQuery(prefix = '?') {
  const { siteId } = useAuth();
  return siteId ? `${prefix}site_id=${siteId}` : '';
}
