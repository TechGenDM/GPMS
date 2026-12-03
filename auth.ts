import NextAuth from 'next-auth';
import Google from 'next-auth/providers/google';
import { appsScriptFetch, getAppsScriptUrl } from '@/lib/appsScript';

// Extend the built-in session types
declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      role?: string;
      status?: string;
    };
  }

  interface User {
    role?: string;
    status?: string;
  }
}

export const { handlers, signIn, signOut, auth } = NextAuth({
  trustHost: true,
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
    }),
  ],
  pages: {
    signIn: '/login',
    error: '/login', // Redirect back to login on error
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      // In a real app, this ensures we only allow users registered in our Google Sheets DB
      if (!user.email) return false;

      try {
        // Ask Apps Script directly (server-side, with the shared secret).
        // This used to go through a public /api/auth/verify route, which let
        // anyone look up any email's role and status.
        const appsScriptUrl = getAppsScriptUrl();
        if (!appsScriptUrl) {
          console.error('[GPMS signIn] APPS_SCRIPT_URL is not set.');
          return false;
        }

        const response = await appsScriptFetch(appsScriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'authenticate',
            payload: { email: user.email },
          }),
          redirect: 'follow',
        });

        if (!response.ok) return false;

        const data = await response.json();

        if (data.success && data.data && data.data.status === 'Active') {
          // Temporarily attach role to user object to pass to jwt
          user.role = data.data.role;
          user.status = data.data.status;
          return true;
        }

        return false;
      } catch (error) {
        console.error('Error during signIn verification:', error);
        return false;
      }
    },
    async jwt({ token, user }) {
      // User is available during sign-in
      if (user) {
        token.role = user.role;
        token.status = user.status;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.role = token.role as string;
        session.user.status = token.status as string;
      }
      return session;
    },
  },
  session: {
    strategy: 'jwt',
  },
});
