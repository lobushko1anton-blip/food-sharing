import type { FC, ReactNode } from 'react';
import { createContext, useContext, useState } from 'react';
import { authService } from '../services/authService';
import { AuthResult, ProfileInput, RegisterPayload, User } from '../types/user';

interface AuthContextValue {
  user: User | null;
  login: (email: string, password: string) => boolean;
  register: (payload: RegisterPayload) => AuthResult;
  logout: () => void;
  updateProfile: (input: ProfileInput) => boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => authService.getCurrentUser());

  const login = (email: string, password: string): boolean => {
    const loggedIn = authService.login(email, password);
    if (loggedIn) {
      setUser(loggedIn);
      return true;
    }
    return false;
  };

  const register = (payload: RegisterPayload): AuthResult => {
    const result = authService.register(payload);
    if (result.ok && result.user) {
      setUser(result.user);
    }
    return result;
  };

  const updateProfile = (input: ProfileInput): boolean => {
    if (!user) return false;
    const next = authService.updateProfile(user, input);
    if (!next) return false;
    setUser(next);
    return true;
  };

  const logout = () => {
    authService.logout();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, login, register, logout, updateProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth має використовуватися всередині AuthProvider');
  return ctx;
};
