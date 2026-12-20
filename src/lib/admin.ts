import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { Customer, Receipt } from '../types';

export const ADMIN_EMAIL = 'dafterwasl@gmail.com';

export function isAdminUser(user: User | null | undefined): boolean {
  if (!user || !user.email || !user.emailVerified) return false;
  return user.email.toLowerCase() === ADMIN_EMAIL;
}

export interface AdminUserProfile {
  userId: string;
  email: string;
  displayName?: string;
}

export interface AdminUserSummary {
  userId: string;
  email?: string;
  displayName?: string;
  receipts: Receipt[];
  customers: Customer[];
}

export async function syncUserProfile(user: User): Promise<void> {
  if (!user || !user.uid || !user.email || !user.emailVerified) return;
  const path = `users/${user.uid}`;
  try {
    const profileRef = doc(db, path);
    const payload: Record<string, unknown> = {
      userId: user.uid,
      email: user.email,
      updatedAt: serverTimestamp(),
    };
    const trimmedName = user.displayName?.trim();
    if (trimmedName) {
      payload.displayName = trimmedName.slice(0, 200);
    }
    await setDoc(profileRef, payload, { merge: true });
  } catch (error) {
    // Non-blocking profile sync; log context without interrupting login flow
    console.warn('User profile sync warning:', error instanceof Error ? error.message : String(error));
  }
}

async function fetchAllFromCollectionGroup(groupName: 'receipts' | 'customers'): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const PAGE_SIZE = 500;
  const MAX_DOCS = 10000;
  const results: QueryDocumentSnapshot<DocumentData>[] = [];
  let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;

  while (results.length < MAX_DOCS) {
    const q = lastDoc
      ? query(collectionGroup(db, groupName), startAfter(lastDoc), limit(PAGE_SIZE))
      : query(collectionGroup(db, groupName), limit(PAGE_SIZE));
    const snap = await getDocs(q);
    results.push(...snap.docs);
    if (snap.docs.length < PAGE_SIZE) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }

  return results;
}

function getParentUserId(docSnap: QueryDocumentSnapshot<DocumentData>): string | null {
  const dataUid = docSnap.data()?.userId;
  if (typeof dataUid === 'string' && dataUid.trim()) {
    return dataUid.trim();
  }
  // Path shape: users/{userId}/receipts/{receiptId}
  const userDocRef = docSnap.ref.parent.parent;
  return userDocRef?.id || null;
}

export async function fetchAllUsersData(): Promise<AdminUserSummary[]> {
  if (!auth.currentUser || !isAdminUser(auth.currentUser)) {
    throw new Error('دەسەڵاتی ئەدمینت نییە.');
  }

  try {
    const [profilesSnap, receiptDocs, customerDocs] = await Promise.all([
      getDocs(query(collection(db, 'users'), limit(1000))),
      fetchAllFromCollectionGroup('receipts'),
      fetchAllFromCollectionGroup('customers'),
    ]);

    const map = new Map<string, AdminUserSummary>();

    const ensureUser = (uid: string): AdminUserSummary => {
      let entry = map.get(uid);
      if (!entry) {
        entry = { userId: uid, receipts: [], customers: [] };
        map.set(uid, entry);
      }
      return entry;
    };

    profilesSnap.docs.forEach((docSnap) => {
      const d = docSnap.data();
      const entry = ensureUser(docSnap.id);
      if (typeof d.email === 'string') entry.email = d.email;
      if (typeof d.displayName === 'string') entry.displayName = d.displayName;
    });

    receiptDocs.forEach((docSnap) => {
      const uid = getParentUserId(docSnap);
      if (!uid) return;
      const entry = ensureUser(uid);
      entry.receipts.push({
        id: docSnap.id,
        ...(docSnap.data() as Omit<Receipt, 'id'>),
      });
    });

    customerDocs.forEach((docSnap) => {
      const uid = getParentUserId(docSnap);
      if (!uid) return;
      const entry = ensureUser(uid);
      entry.customers.push({
        id: docSnap.id,
        ...(docSnap.data() as Omit<Customer, 'id'>),
      });
    });

    const summaries = Array.from(map.values());
    summaries.forEach((s) => {
      s.receipts.sort((a, b) => (b.receiptNumber || 0) - (a.receiptNumber || 0));
    });

    return summaries.sort((a, b) => {
      const totalA = a.receipts.length + a.customers.length;
      const totalB = b.receipts.length + b.customers.length;
      return totalB - totalA;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'collectionGroup:receipts,customers');
    throw error;
  }
}

export async function fetchUserDataByUid(uid: string): Promise<AdminUserSummary> {
  if (!auth.currentUser || !isAdminUser(auth.currentUser)) {
    throw new Error('دەسەڵاتی ئەدمینت نییە.');
  }
  const cleanUid = uid.trim();
  if (!cleanUid || !/^[a-zA-Z0-9_\-]{1,128}$/.test(cleanUid)) {
    throw new Error('کۆدی UID دروست نییە.');
  }

  try {
    const [profileSnap, receiptsSnap, customersSnap] = await Promise.all([
      getDoc(doc(db, `users/${cleanUid}`)),
      getDocs(collection(db, `users/${cleanUid}/receipts`)),
      getDocs(collection(db, `users/${cleanUid}/customers`)),
    ]);

    const receipts = receiptsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Receipt, 'id'>) }))
      .sort((a, b) => (b.receiptNumber || 0) - (a.receiptNumber || 0));

    const customers = customersSnap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<Customer, 'id'>),
    }));

    const profileData = profileSnap.exists() ? profileSnap.data() : {};

    return {
      userId: cleanUid,
      email: typeof profileData.email === 'string' ? profileData.email : undefined,
      displayName: typeof profileData.displayName === 'string' ? profileData.displayName : undefined,
      receipts,
      customers,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${cleanUid}`);
    throw error;
  }
}

function serializeReceipt(r: Receipt) {
  return {
    receiptNumber: r.receiptNumber,
    date: r.date,
    ...(r.type ? { type: r.type } : {}),
    ...(r.amountDinar !== undefined ? { amountDinar: r.amountDinar } : {}),
    ...(r.amountDollar !== undefined ? { amountDollar: r.amountDollar } : {}),
    ...(r.building !== undefined ? { building: r.building } : {}),
    ...(r.apartmentNumber !== undefined ? { apartmentNumber: r.apartmentNumber } : {}),
    ...(r.receivedFrom !== undefined ? { receivedFrom: r.receivedFrom } : {}),
    ...(r.amountText !== undefined ? { amountText: r.amountText } : {}),
    ...(r.forMonth !== undefined ? { forMonth: r.forMonth } : {}),
    ...(r.documentTo !== undefined ? { documentTo: r.documentTo } : {}),
    ...(r.subject !== undefined ? { subject: r.subject } : {}),
    ...(r.content !== undefined ? { content: r.content } : {}),
    ...(r.contentFontSize !== undefined ? { contentFontSize: r.contentFontSize } : {}),
    ...(r.contentIsBold !== undefined ? { contentIsBold: r.contentIsBold } : {}),
    ...(r.contentAlign !== undefined ? { contentAlign: r.contentAlign } : {}),
    ...(r.subjectFontSize !== undefined ? { subjectFontSize: r.subjectFontSize } : {}),
    ...(r.subjectIsBold !== undefined ? { subjectIsBold: r.subjectIsBold } : {}),
  };
}

function serializeCustomer(c: Customer) {
  return {
    name: c.name,
    ...(c.building !== undefined ? { building: c.building } : {}),
    ...(c.apartmentNumber !== undefined ? { apartmentNumber: c.apartmentNumber } : {}),
    ...(c.phone !== undefined ? { phone: c.phone } : {}),
    ...(c.notes !== undefined ? { notes: c.notes } : {}),
  };
}

function triggerJsonDownload(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function sanitizeFilenameSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60) || 'user';
}

export function downloadUserJsonBackup(summary: AdminUserSummary) {
  const dateStamp = new Date().toISOString().split('T')[0];
  const label = sanitizeFilenameSegment(summary.email || summary.userId);
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    sourceEmail: summary.email || null,
    sourceUserId: summary.userId,
    receipts: summary.receipts.map(serializeReceipt),
    customers: summary.customers.map(serializeCustomer),
  };
  triggerJsonDownload(`fria-user-${label}-${dateStamp}.json`, payload);
}

export function downloadAllUsersJsonBackup(summaries: AdminUserSummary[]) {
  const dateStamp = new Date().toISOString().split('T')[0];
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    exportedBy: auth.currentUser?.email || ADMIN_EMAIL,
    totalUsers: summaries.length,
    users: summaries.map((s) => ({
      userId: s.userId,
      email: s.email || null,
      displayName: s.displayName || null,
      receiptCount: s.receipts.length,
      customerCount: s.customers.length,
      receipts: s.receipts.map(serializeReceipt),
      customers: s.customers.map(serializeCustomer),
    })),
  };
  triggerJsonDownload(`fria-all-users-backup-${dateStamp}.json`, payload);
}
