import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isBootstrapAdminEmail,
  OperationType,
} from '../firebase';
import { Transaction, UserProfile } from '../types';
import { canonicalTelegramPhone, resolvePlayerInviteCode } from './playerRegistry';

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const VALID_PLAYER_ID_RE = /^[a-zA-Z0-9_:-]+$/;
const VALID_PHONE_RE = /^(\+?251|0)?[79]\d{8}$|^\+[1-9]\d{6,14}$|^$/;

export function sanitizeFirestoreId(raw: string, prefix: string = 'id'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 110);
  if (!cleaned || !VALID_ID_RE.test(cleaned)) {
    return `${prefix}_${Date.now()}`;
  }
  return cleaned;
}

function clampString(val: unknown, maxLen: number, fallback: string = ''): string {
  const s = typeof val === 'string' ? val.trim() : fallback;
  return s.slice(0, maxLen);
}

function clampPhone(val: unknown): string {
  if (typeof val !== 'string' || !val.trim()) return '';
  const canonical = canonicalTelegramPhone(val).slice(0, 20);
  return VALID_PHONE_RE.test(canonical) ? canonical : '';
}

function clampMoney(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(10000000, Number(num.toFixed(2)));
}

function clampInt(val: unknown): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}

function safePlayerId(raw: unknown, fallback: string): string {
  const s = clampString(raw, 128, fallback);
  return VALID_PLAYER_ID_RE.test(s) ? s : sanitizeFirestoreId(s || fallback, 'pl');
}

export async function syncUserProfileToFirestore(
  uid: string,
  user: UserProfile,
  transactions: Transaction[]
): Promise<Partial<UserProfile> | null> {
  const cleanUid = sanitizeFirestoreId(uid, 'u');
  const publicPath = `users/${cleanUid}`;
  const privatePath = `users/${cleanUid}/private/wallet`;
  const isAdminSession = isBootstrapAdminEmail(auth.currentUser?.email);

  const playerName = clampString(user.name, 120, 'Player') || 'Player';
  const playerId = safePlayerId(user.id, cleanUid);
  const localPhone = clampPhone(user.phone);
  const localVerified = Boolean(user.phoneVerified && localPhone);

  let mergedFromCloud: Partial<UserProfile> | null = null;
  const resolvedInviteFallback = resolvePlayerInviteCode({
    id: playerId,
    name: playerName,
    phone: localPhone,
    phoneVerified: localVerified,
    inviteCode: user.inviteCode,
  });

  try {
    const publicRef = doc(db, 'users', cleanUid);
    const existingPublic = await getDoc(publicRef);
    const prevPub = existingPublic.exists() ? existingPublic.data() : null;
    const publicInvite = resolvePlayerInviteCode({
      id: playerId,
      name: playerName,
      phone: localPhone,
      phoneVerified: localVerified,
      inviteCode:
        user.inviteCode ||
        (typeof prevPub?.inviteCode === 'string' ? prevPub.inviteCode : undefined) ||
        resolvedInviteFallback,
    });
    const publicPayload: Record<string, unknown> = {
      uid: cleanUid,
      playerId,
      name: playerName,
      username: clampString(user.username, 80, ''),
      avatar: clampString(user.avatar || playerName.charAt(0).toUpperCase(), 16, 'S'),
      inviteCode: clampString(publicInvite, 64, resolvedInviteFallback),
      createdAt: existingPublic.exists()
        ? existingPublic.data()?.createdAt || serverTimestamp()
        : serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (
      !prevPub ||
      prevPub.name !== publicPayload.name ||
      prevPub.username !== publicPayload.username ||
      prevPub.playerId !== publicPayload.playerId ||
      (prevPub.inviteCode || '') !== publicPayload.inviteCode
    ) {
      await setDoc(publicRef, publicPayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  try {
    const privateRef = doc(db, 'users', cleanUid, 'private', 'wallet');
    const existingPrivate = await getDoc(privateRef);
    const cloudData = existingPrivate.exists() ? existingPrivate.data() : null;

    const cloudPhone = cloudData ? clampPhone(cloudData.phone) : '';
    const cloudVerified = Boolean(cloudData?.phoneVerified && cloudPhone);

    // Permanent phone preservation across cloud & local
    const finalPhone = cloudVerified ? cloudPhone : localPhone || cloudPhone;
    const finalVerified = Boolean(cloudVerified || localVerified);
    const finalPhoneSharedAt = clampString(
      cloudVerified ? cloudData?.phoneSharedAt || user.phoneSharedAt : user.phoneSharedAt || cloudData?.phoneSharedAt,
      64
    );

    const cloudPlay = cloudData ? clampMoney(cloudData.playWallet) : 0;
    const localPlay = clampMoney(user.playWallet);
    const cloudMain = cloudData ? clampMoney(cloudData.mainWallet) : 0;
    const cloudFriends = cloudData ? clampInt(cloudData.friendsJoined) : 0;
    const cloudEarned = cloudData ? clampMoney(cloudData.earnedFromRefs) : 0;

    // Security rule alignment: non-admins cannot mutate server-authoritative balances via client Firestore SDK
    const finalPlayWallet = isAdminSession
      ? existingPrivate.exists() && localPlay === 10 && cloudPlay > 10
        ? cloudPlay
        : Math.max(localPlay, existingPrivate.exists() && !user.updatedAtMs ? cloudPlay : localPlay)
      : existingPrivate.exists()
      ? cloudPlay
      : Math.min(10, localPlay);

    const finalMainWallet = isAdminSession
      ? Math.max(clampMoney(user.mainWallet), cloudMain)
      : existingPrivate.exists()
      ? cloudMain
      : 0;

    const finalFriendsJoined = isAdminSession
      ? Math.max(clampInt(user.friendsJoined), cloudFriends)
      : existingPrivate.exists()
      ? cloudFriends
      : 0;

    const finalEarnedFromRefs = isAdminSession
      ? Math.max(clampMoney(user.earnedFromRefs), cloudEarned)
      : existingPrivate.exists()
      ? cloudEarned
      : 0;

    const finalName =
      playerName === 'Player' || playerName === 'MAKBEL'
        ? clampString(cloudData?.name, 120, playerName) || playerName
        : playerName;

    const privatePayload: Record<string, unknown> = {
      uid: cleanUid,
      playerId,
      name: finalName,
      phone: finalPhone,
      phoneVerified: finalVerified,
      ...(finalPhoneSharedAt ? { phoneSharedAt: finalPhoneSharedAt } : {}),
      playWallet: finalPlayWallet,
      mainWallet: finalMainWallet,
      friendsJoined: finalFriendsJoined,
      earnedFromRefs: finalEarnedFromRefs,
      botStarted: Boolean(user.botStarted || cloudData?.botStarted),
      registeredAt: clampString(user.registeredAt || cloudData?.registeredAt, 64),
      createdAt: cloudData?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const needsPrivateWrite =
      !cloudData ||
      cloudData.name !== privatePayload.name ||
      (cloudData.phone || '') !== privatePayload.phone ||
      Boolean(cloudData.phoneVerified) !== Boolean(privatePayload.phoneVerified) ||
      (isAdminSession &&
        (cloudData.playWallet !== privatePayload.playWallet ||
          cloudData.mainWallet !== privatePayload.mainWallet ||
          (cloudData.friendsJoined || 0) !== privatePayload.friendsJoined ||
          (cloudData.earnedFromRefs || 0) !== privatePayload.earnedFromRefs));

    if (needsPrivateWrite) {
      await setDoc(privateRef, privatePayload);
    }

    const verifiedInviteCode = resolvePlayerInviteCode({
      id: playerId,
      name: finalName,
      phone: finalPhone,
      phoneVerified: finalVerified,
      inviteCode: user.inviteCode,
    });
    if (verifiedInviteCode && verifiedInviteCode !== resolvedInviteFallback) {
      try {
        const publicRef = doc(db, 'users', cleanUid);
        const existingPublic = await getDoc(publicRef);
        const prevPub = existingPublic.exists() ? existingPublic.data() : null;
        if (prevPub && (prevPub.inviteCode || '') !== verifiedInviteCode) {
          await setDoc(publicRef, {
            uid: cleanUid,
            playerId,
            name: finalName,
            username: clampString(user.username, 80, ''),
            avatar: clampString(user.avatar || finalName.charAt(0).toUpperCase(), 16, 'S'),
            inviteCode: clampString(verifiedInviteCode, 64, resolvedInviteFallback),
            createdAt: prevPub.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // non-blocking public inviteCode sync
      }
    }

    mergedFromCloud = {
      name: finalName,
      ...(finalPhone ? { phone: finalPhone } : {}),
      phoneVerified: finalVerified,
      ...(finalPhoneSharedAt ? { phoneSharedAt: finalPhoneSharedAt } : {}),
      ...(isAdminSession || existingPrivate.exists()
        ? {
            playWallet: finalPlayWallet,
            mainWallet: finalMainWallet,
            friendsJoined: finalFriendsJoined,
            earnedFromRefs: finalEarnedFromRefs,
          }
        : {}),
      inviteCode: verifiedInviteCode,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privatePath);
  }

  // Persist eligible transactions scoped strictly to uid (non-admins may only log pending deposit/withdraw intents)
  const userTxs = transactions
    .filter(
      (tx) =>
        isAdminSession ||
        ((tx.type === 'deposit' || tx.type === 'withdraw') && tx.status === 'pending')
    )
    .slice(0, 15);
  for (const tx of userTxs) {
    const cleanTxId = sanitizeFirestoreId(tx.id, 'tx');
    const txPath = `transactions/${cleanTxId}`;
    const txRef = doc(db, 'transactions', cleanTxId);
    let docExists = false;
    try {
      const snap = await getDoc(txRef);
      docExists = snap.exists();
    } catch {
      docExists = false;
    }
    if (!docExists) {
      try {
        await setDoc(txRef, {
          txId: cleanTxId,
          uid: cleanUid,
          userId: clampString(tx.userId || user.id, 128),
          userName: clampString(tx.userName || playerName, 120),
          userPhone: clampPhone(tx.userPhone || user.phone),
          type: ['deposit', 'withdraw', 'win', 'stake', 'bet', 'bonus', 'transfer_in', 'transfer_out'].includes(tx.type)
            ? tx.type
            : 'deposit',
          amount: clampMoney(tx.amount),
          status: ['pending', 'success', 'failed'].includes(tx.status) ? tx.status : 'pending',
          method: clampString(tx.method, 80),
          accountNumber: clampString(tx.accountNumber, 120),
          timestamp: clampString(tx.timestamp, 64, new Date().toISOString()),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, txPath);
      }
    }
  }

  return mergedFromCloud;
}

export async function loadUserWalletFromFirestore(
  uid: string
): Promise<Partial<UserProfile> | null> {
  const cleanUid = sanitizeFirestoreId(uid, 'u');
  const privatePath = `users/${cleanUid}/private/wallet`;
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid, 'private', 'wallet'));
    if (!snap.exists()) return null;
    const d = snap.data();
    const phone = clampPhone(d.phone);
    return {
      name: clampString(d.name, 120, 'Player'),
      ...(phone ? { phone } : {}),
      phoneVerified: Boolean(d.phoneVerified && phone),
      ...(d.phoneSharedAt ? { phoneSharedAt: clampString(d.phoneSharedAt, 64) } : {}),
      playWallet: clampMoney(d.playWallet),
      mainWallet: clampMoney(d.mainWallet),
      friendsJoined: clampInt(d.friendsJoined),
      earnedFromRefs: clampMoney(d.earnedFromRefs),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, privatePath);
  }
}

export async function syncAdminRegistryWithFirestore(
  players: UserProfile[],
  transactions: Transaction[],
  adminUid: string
): Promise<{ cloudPlayers: UserProfile[]; syncedCount: number }> {
  if (!isBootstrapAdminEmail(auth.currentUser?.email)) {
    return { cloudPlayers: [], syncedCount: 0 };
  }
  const cleanAdminUid = sanitizeFirestoreId(adminUid, 'admin');
  const registryCol = collection(db, 'registered_players');
  let cloudPlayers: UserProfile[] = [];

  try {
    const snap = await getDocs(query(registryCol, limit(200)));
    cloudPlayers = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const phone = clampPhone(d.phone);
      return {
        id: clampString(d.playerId, 128),
        name: clampString(d.name, 120, 'Player'),
        username: clampString(d.username, 80),
        ...(phone ? { phone } : {}),
        phoneVerified: Boolean(d.phoneVerified && phone),
        ...(d.phoneSharedAt ? { phoneSharedAt: clampString(d.phoneSharedAt, 64) } : {}),
        playWallet: clampMoney(d.playWallet),
        mainWallet: clampMoney(d.mainWallet),
        friendsJoined: clampInt(d.friendsJoined),
        earnedFromRefs: clampMoney(d.earnedFromRefs),
        botStarted: Boolean(d.botStarted),
        registeredAt: clampString(d.registeredAt, 64),
        avatar: clampString(d.avatar, 16, 'S'),
        inviteCode: resolvePlayerInviteCode({
          id: clampString(d.playerId, 128),
          name: clampString(d.name, 120, 'Player'),
          phone,
          phoneVerified: Boolean(d.phoneVerified && phone),
          inviteCode: clampString(d.inviteCode, 64),
        }),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'registered_players');
  }

  const cloudById = new Map<string, UserProfile>();
  for (const cp of cloudPlayers) {
    if (cp.id) cloudById.set(cp.id, cp);
  }

  let syncedCount = 0;
  for (const pl of players.slice(0, 150)) {
    if (!pl?.id) continue;
    const key = sanitizeFirestoreId(pl.id, 'p');
    const path = `registered_players/${key}`;
    try {
      const docRef = doc(db, 'registered_players', key);
      const existingSnap = await getDoc(docRef);
      const prev = existingSnap.exists() ? existingSnap.data() : null;

      const prevPhone = prev ? clampPhone(prev.phone) : '';
      const prevVerified = Boolean(prev?.phoneVerified && prevPhone);
      const incomingPhone = clampPhone(pl.phone);
      const incomingVerified = Boolean(pl.phoneVerified && incomingPhone);

      const finalPhone = prevVerified ? prevPhone : incomingPhone || prevPhone;
      const finalVerified = Boolean(prevVerified || incomingVerified);

      const payload: Record<string, unknown> = {
        playerId: safePlayerId(pl.id, key),
        name: clampString(pl.name, 120, 'Player') || 'Player',
        username: clampString(pl.username, 80),
        phone: finalPhone,
        phoneVerified: finalVerified,
        ...(pl.phoneSharedAt || prev?.phoneSharedAt
          ? { phoneSharedAt: clampString(pl.phoneSharedAt || prev?.phoneSharedAt, 64) }
          : {}),
        playWallet: clampMoney(pl.playWallet),
        mainWallet: clampMoney(pl.mainWallet),
        friendsJoined: clampInt(pl.friendsJoined),
        earnedFromRefs: clampMoney(pl.earnedFromRefs),
        botStarted: Boolean(pl.botStarted || prev?.botStarted),
        registeredAt: clampString(pl.registeredAt || prev?.registeredAt, 64),
        avatar: clampString(pl.avatar || pl.name?.charAt(0), 16, 'S'),
        inviteCode: clampString(
          resolvePlayerInviteCode({
            id: safePlayerId(pl.id, key),
            name: clampString(pl.name, 120, 'Player') || 'Player',
            phone: finalPhone,
            phoneVerified: finalVerified,
            inviteCode: pl.inviteCode || (typeof prev?.inviteCode === 'string' ? prev.inviteCode : undefined),
          }),
          64
        ),
        createdAt: prev?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const changed =
        !prev ||
        prev.name !== payload.name ||
        (prev.phone || '') !== payload.phone ||
        Boolean(prev.phoneVerified) !== Boolean(payload.phoneVerified) ||
        prev.playWallet !== payload.playWallet ||
        prev.mainWallet !== payload.mainWallet ||
        (prev.friendsJoined || 0) !== payload.friendsJoined ||
        (prev.inviteCode || '') !== payload.inviteCode;

      if (changed) {
        await setDoc(docRef, payload);
        syncedCount += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  for (const tx of transactions.slice(0, 40)) {
    if (!tx?.id) continue;
    const cleanTxId = sanitizeFirestoreId(tx.id, 'tx');
    const txPath = `transactions/${cleanTxId}`;
    const txRef = doc(db, 'transactions', cleanTxId);
    let existingTxData: Record<string, unknown> | null = null;
    try {
      const snap = await getDoc(txRef);
      existingTxData = snap.exists() ? snap.data() : null;
    } catch {
      existingTxData = null;
    }
    const nextStatus = ['pending', 'success', 'failed'].includes(tx.status) ? tx.status : 'success';
    if (!existingTxData) {
      try {
        await setDoc(txRef, {
          txId: cleanTxId,
          uid: cleanAdminUid,
          userId: clampString(tx.userId || 'owner', 128),
          userName: clampString(tx.userName || 'Player', 120),
          userPhone: clampPhone(tx.userPhone),
          type: ['deposit', 'withdraw', 'win', 'stake', 'bet', 'bonus', 'transfer_in', 'transfer_out'].includes(tx.type)
            ? tx.type
            : 'bonus',
          amount: clampMoney(tx.amount),
          status: nextStatus,
          method: clampString(tx.method, 80),
          accountNumber: clampString(tx.accountNumber, 120),
          timestamp: clampString(tx.timestamp, 64, new Date().toISOString()),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, txPath);
      }
    } else if (existingTxData.status === 'pending' && nextStatus !== 'pending') {
      try {
        await setDoc(
          txRef,
          {
            ...existingTxData,
            status: nextStatus,
            userPhone: clampPhone(tx.userPhone || existingTxData.userPhone),
            updatedAt: serverTimestamp(),
          }
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, txPath);
      }
    }
  }

  return { cloudPlayers, syncedCount };
}

export async function queryUserTransactionsFromFirestore(
  uid: string
): Promise<Transaction[]> {
  const cleanUid = sanitizeFirestoreId(uid, 'u');
  try {
    const q = query(
      collection(db, 'transactions'),
      where('uid', '==', cleanUid),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const v = d.data();
      return {
        id: clampString(v.txId, 128),
        userId: clampString(v.userId, 128),
        userName: clampString(v.userName, 120),
        userPhone: clampPhone(v.userPhone),
        type: v.type,
        amount: clampMoney(v.amount),
        status: v.status,
        method: clampString(v.method, 80),
        accountNumber: clampString(v.accountNumber, 120),
        timestamp: clampString(v.timestamp, 64),
      } as Transaction;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'transactions');
  }
}
