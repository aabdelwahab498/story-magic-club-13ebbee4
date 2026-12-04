import { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { authApi, type MeResponse } from "@/api/auth.api";
import { AppRole, PermissionKey } from "@/lib/rbac";

/** One renewable caller session for Backend Core, Cloud functions and RLS. */
interface AuthCtx {
  session: Session | null;
  user: User | null;
  roles: AppRole[];
  permissions: PermissionKey[];
  hasPermission: (key: PermissionKey) => boolean;
  hasRole: (role: AppRole) => boolean;
  isAdmin: boolean;
  isEditor: boolean;
  isStaff: boolean;
  loading: boolean;
  signOut: () => Promise<void>;
  refreshAdmin: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [meData, setMeData] = useState<MeResponse | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const currentSession = useRef<Session | null>(null);
  const revision = useRef(0);
  const mounted = useRef(false);

  const applySession = useCallback((next: Session | null) => {
    const version = ++revision.current;
    if (currentSession.current?.user.id !== next?.user.id) {
      // Cancel/remove account data before a different identity becomes visible.
      queryClient.clear();
    }
    currentSession.current = next;
    setSession(next);
    setMeData(null);
    setAuthLoading(!!next);
    return version;
  }, [queryClient]);

  const fetchMe = useCallback(async (next: Session, version: number) => {
    try {
      const me = await authApi.getMe();
      if (mounted.current && revision.current === version && me.id === next.user.id) {
        setMeData(me);
      }
    } catch {
      // A failed role lookup must not grant privileges or destroy a valid caller session.
    } finally {
      if (mounted.current && revision.current === version) setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let eventSeen = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => {
      eventSeen = true;
      const version = applySession(next);
      if (next) {
        // Auth callbacks run under the auth client's lock; defer API/getSession calls.
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (mounted.current && revision.current === version) void fetchMe(next, version);
        }, 0);
        timers.add(timer);
      }
    });
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted.current || eventSeen) return;
      const next = error ? null : data.session;
      const version = applySession(next);
      if (next) void fetchMe(next, version);
    }).catch(() => {
      if (mounted.current && !eventSeen) applySession(null);
    });
    return () => {
      mounted.current = false;
      ++revision.current;
      subscription.unsubscribe();
      timers.forEach(clearTimeout);
    };
  }, [applySession, fetchMe]);

  const refreshAdmin = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession();
    if (!mounted.current) return;
    const next = error ? null : data.session;
    const version = applySession(next);
    if (next) await fetchMe(next, version);
  }, [applySession, fetchMe]);

  const signOut = useCallback(async () => {
    applySession(null);
    await authApi.signOut();
  }, [applySession]);

  // Backend identity must match the current session, including during account switches.
  const verifiedMe = meData?.id === session?.user.id ? meData : null;
  const roles = verifiedMe?.roles ?? [];
  const permissions = verifiedMe?.permissions ?? [];
  const hasRole = (role: AppRole) => roles.includes(role);
  const hasPermission = (key: PermissionKey) => permissions.includes(key);
  const isAdmin = hasRole("admin");
  const isEditor = hasRole("editor");

  return (
    <Ctx.Provider value={{ session, user: session?.user ?? null, roles, permissions,
      hasPermission, hasRole, isAdmin, isEditor, isStaff: isAdmin || isEditor,
      loading: authLoading, signOut, refreshAdmin }}>
      {children}
    </Ctx.Provider>
  );
};

export const useAuth = () => {
  const value = useContext(Ctx);
  if (!value) throw new Error("useAuth must be used within AuthProvider");
  return value;
};
