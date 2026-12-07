import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, type ReactNode } from 'react';
import { api, ApiError, setCsrfToken } from '../api/client';
import { SignIn } from './SignIn';

export interface Me {
  userId: string;
  email: string;
  displayName: string;
  roles: string[];
  method: string;
  csrfToken: string;
}

interface AuthValue {
  me: Me;
  hasRole: (...roles: string[]) => boolean;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

/** Loads the signed-in user; shows the sign-in page when there is no session. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const me = await api.get<Me>('/api/auth/me');
        setCsrfToken(me.csrfToken);
        return me;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    retry: false,
    staleTime: Infinity,
  });

  if (meQuery.isLoading) return null;
  if (!meQuery.data) return <SignIn onSignedIn={() => qc.invalidateQueries({ queryKey: ['me'] })} />;

  const me = meQuery.data;
  const value: AuthValue = {
    me,
    hasRole: (...roles) => roles.some((r) => me.roles.includes(r)),
    logout: async () => {
      await api.post('/api/auth/logout');
      qc.clear();
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
