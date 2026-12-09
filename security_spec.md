# Shega Bingo Security Specification (Phase 0 TDD & Fortress Rules)

## 1. System Architecture & Threat Model
Shega Bingo is an Ethiopian Telegram Mini App & Bot platform with real-time multiplayer bingo, peer-to-peer wallet transfers, and automated Telebirr deposit verifications.
The Firestore database (`ai-studio-shegabingo-66b95d6b-a89b-4296-b5c3-e3489e5a2df7`) stores user accounts, isolated private wallets, ledger transactions, and admin player registries.

## 2. Core Data Invariants
1. **Default Deny (Global Catch-All)**:
   All unmatched collections, documents, and subcollections are denied by default (`match /{document=**} { allow read, write: if false; }`).
2. **Strict Identity & Verification**:
   All standard client reads and writes require verified authentication (`request.auth != null && request.auth.token.email_verified == true`). Anonymous or unverified auth tokens cannot perform standard operations.
3. **Master Gate & Split Collection PII Isolation**:
   Personally Identifiable Information (PII) including phone numbers, verification timestamps, and wallet balances live exclusively under `/users/{userId}/private/wallet`. Public profiles under `/users/{userId}` contain zero PII and are strictly decoupled.
4. **Relational Sync Invariant (Parent Existence)**:
   A private wallet document `/users/{userId}/private/wallet` cannot exist without the parent `/users/{userId}` existing or being created atomically in the same batch (`exists(/databases/$(database)/documents/users/$(userId)) || existsAfter(/databases/$(database)/documents/users/$(userId))`).
5. **Permanent Verified Phone Lock**:
   Once a user has verified their phone number (`phoneVerified == true` with a valid Ethiopian phone), non-admin users can never unset `phoneVerified` or alter the phone number.
6. **Immortal Fields**:
   Immutable identifiers (`uid`, `userId`, `playerId`, `txId`) and server creation timestamps (`createdAt`) can never be modified after document creation (`incoming().uid == existing().uid && incoming().createdAt == existing().createdAt`).
7. **Temporal Server Integrity**:
   All client write operations must bind their timestamps to Firestore server time (`incoming().createdAt == request.time && incoming().updatedAt == request.time`).
8. **Terminal State Locking on Ledger Transactions**:
   Once a transaction reaches `status in ['success', 'failed']`, non-admin users cannot alter `status`, `amount`, `type`, or recipient. Only authorized admins can resolve or transition pending transactions.
9. **Deposit / Withdrawal Self-Approval Prevention**:
   Ordinary players creating deposit or withdrawal requests can ONLY create them with `status == 'pending'`. Direct self-crediting (`status: 'success'`) is blocked at the rule level.
10. **Admin Authority & Spoofing Guard**:
    Admin privileges require verified email (`email_verified == true`) matching `makbel2728@gmail.com` or `ma1992.27.28@gmail.com`, or an explicit role document in `/admins/{adminUid}`. Unverified emails with matching email strings are rejected.
11. **Total Array & String Boundary Guard**:
    Every string has an explicit `.size()` check, every ID matches `^[a-zA-Z0-9_\-]+$`, and every monetary balance is bounded between `0` and `10,000,000` Birr.
12. **Denial of Wallet Defense**:
    Rules execute in strict cost-optimized order: (1) Auth check, (2) Static schema and size validation, and (3) Relational `exists()` / `get()` lookups.

## 3. The "Dirty Dozen" Adversarial Test Payloads

| # | Attack Vector | Payload / Operation | Expected Security Response |
|---|---|---|---|
| 1 | **Unauthenticated Snoop** | `GET /users/u123/private/wallet` with `request.auth == null` | `PERMISSION_DENIED` |
| 2 | **Email Spoofing Attack** | `GET /admins/admin1` with email `makbel2728@gmail.com` but `email_verified: false` | `PERMISSION_DENIED` |
| 3 | **Cross-User Snooping** | User `u1` reading `GET /users/u2/private/wallet` | `PERMISSION_DENIED` |
| 4 | **Blanket List Scraping** | Query `GET /transactions` without `where('uid', '==', auth.uid)` filter | `PERMISSION_DENIED` |
| 5 | **Shadow Field Injection** | Create `/users/u1` with ghost field `{ isAdmin: true, role: 'superadmin' }` | `PERMISSION_DENIED` |
| 6 | **Verified Phone Hijack** | Update `/users/u1/private/wallet` changing phone from `0910961881` to `0922334455` after verification | `PERMISSION_DENIED` |
| 7 | **ID Poisoning / Buffer Overflow** | Create `/users/{longId}` with 2KB string or path traversal chars `../` | `PERMISSION_DENIED` |
| 8 | **Malformed Phone Injection** | Write phone `"javascript:alert(1)"` or `"12345"` violating Ethiopian format | `PERMISSION_DENIED` |
| 9 | **Client Timestamp Forgery** | Create `/users/u1` with client-forged timestamp `createdAt: "2020-01-01T00:00:00Z"` | `PERMISSION_DENIED` |
| 10 | **Privilege Escalation** | Regular user creating an entry in `/admins/{uid}` or modifying role | `PERMISSION_DENIED` |
| 11 | **Terminal State Tampering** | Ordinary user updating transaction `tx_123` whose status is already `'success'` | `PERMISSION_DENIED` |
| 12 | **Deposit Self-Credit Fraud** | Non-admin user creating `/transactions/tx_fake` with `type: 'deposit'` and `status: 'success'` | `PERMISSION_DENIED` |
