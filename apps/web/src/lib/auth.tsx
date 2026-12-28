"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, refreshSession, __setAccessToken, type User } from "./api.js";

interface AuthState {
  user: User | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithOtp: (email: string, code: string) => Promise<void>;
  updateUser: (user: User) => void;
  register: (input: {
    email: string;
    name: string;
    password: string;
    inviteToken?: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Silent restore: the httpOnly refresh cookie is the session; a fresh
    // access token is minted without the user typing anything.
    refreshSession()
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setReady(true));
  }, []);

  const updateUser = useCallback((next: User) => setUser(next), []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.login({ email, password });
    setUser(res.user);
  }, []);

  const loginWithOtp = useCallback(async (email: string, code: string) => {
    const res = await api.verifyOtp({ email, code });
    setUser(res.user);
  }, []);

  const register = useCallback(
    async (input: { email: string; name: string; password: string; inviteToken?: string }) => {
      const res = await api.register(input);
      setUser(res.user);
    },
    [],
  );

  const logout = useCallback(async () => {
    await api.logout();
    __setAccessToken(null);
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, ready, login, loginWithOtp, updateUser, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
