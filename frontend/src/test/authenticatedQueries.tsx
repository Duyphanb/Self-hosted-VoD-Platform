import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from '../features/auth/AuthContext';

function AuthenticatedContent({ children }: { children: ReactNode }) {
  return useAuth().isAuthenticated ? children : null;
}

export function AuthenticatedTestProvider({ children }: { children: ReactNode }) {
  return <AuthProvider><AuthenticatedContent>{children}</AuthenticatedContent></AuthProvider>;
}
