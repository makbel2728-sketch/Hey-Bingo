export interface UserProfile {
  id: string;
  name: string;
  username: string;
  phone?: string;
  phoneVerified?: boolean;
  registeredAt?: string;
  registeredAtMs?: number;
  phoneSharedAt?: string;
  phoneSharedAtMs?: number;
  botStarted?: boolean;
  botStartedAt?: string;
  mainWallet: number;
  playWallet: number;
  friendsJoined: number;
  earnedFromRefs: number;
  inviteCode: string;
  avatar: string;
  referredBy?: string;
  referralBonusPaid?: boolean;
  updatedAtMs?: number;
}

export interface Room {
  id: string;
  name: string;
  stake: number;
  pot: number;
  playersCount: number;
  status: 'waiting' | 'playing' | 'ended';
  calledCount: number;
  totalNumbers: number;
}

export interface LeaderboardUser {
  rank: number;
  name: string;
  avatar: string;
  wonAmount: number;
  gamesPlayed: number;
}

export type PaymentMethod = 'Telebirr' | 'CBE';

export interface Transaction {
  id: string;
  userId?: string;
  userName?: string;
  userPhone?: string;
  type: 'deposit' | 'withdraw' | 'win' | 'stake' | 'bonus' | 'transfer_in' | 'transfer_out';
  amount: number;
  timestamp: string;
  status: 'success' | 'pending' | 'failed';
  method?: string;
  accountNumber?: string;
  accountName?: string;
  screenshotUrl?: string;
  adminNote?: string;
}

export interface PlatformState {
  user: UserProfile;
  transactions: Transaction[];
  leaderboard: LeaderboardUser[];
  isOwner?: boolean;
  botUsername?: string;
}

export type TabType = 'play' | 'ranks' | 'wallet' | 'profile';
