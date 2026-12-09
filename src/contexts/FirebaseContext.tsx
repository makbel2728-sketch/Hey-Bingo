import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  auth,
  isBootstrapAdminEmail,
  signInWithFirebaseGoogle,
  signOutFirebase,
  testFirestoreConnection,
} from '../firebase';

interface FirebaseContextValue {
  firebaseUser: User | null;
  authReady: boolean;
  isFirebaseAdmin: boolean;
  firestoreReachable: boolean;
  firestoreOffline: boolean;
  signingIn: boolean;
  authError: string;
  signInWithGoogle: () => Promise<User | null>;
  signOut: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  firebaseUser: null,
  authReady: false,
  isFirebaseAdmin: false,
  firestoreReachable: false,
  firestoreOffline: false,
  signingIn: false,
  authError: '',
  signInWithGoogle: async () => null,
  signOut: async () => {},
});

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [firestoreReachable, setFirestoreReachable] = useState(false);
  const [firestoreOffline, setFirestoreOffline] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    void testFirestoreConnection().then((res) => {
      setFirestoreReachable(res.reachable);
      setFirestoreOffline(res.offline);
    });

    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async (): Promise<User | null> => {
    setSigningIn(true);
    setAuthError('');
    try {
      const cred = await signInWithFirebaseGoogle();
      return cred.user;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Firebase Google sign-in failed.';
      setAuthError(msg);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    await signOutFirebase();
  }, []);

  const isFirebaseAdmin = Boolean(
    firebaseUser?.emailVerified && isBootstrapAdminEmail(firebaseUser.email)
  );

  return (
    <FirebaseContext.Provider
      value={{
        firebaseUser,
        authReady,
        isFirebaseAdmin,
        firestoreReachable,
        firestoreOffline,
        signingIn,
        authError,
        signInWithGoogle,
        signOut: handleSignOut,
      }}
    >
      {children}
    </FirebaseContext.Provider>
  );
};

export function useFirebase(): FirebaseContextValue {
  return useContext(FirebaseContext);
}
