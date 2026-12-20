import { collection, doc, getDoc, getDocs, serverTimestamp, writeBatch } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { Customer, Receipt } from '../types';

export interface BackupPayload {
  version: number;
  exportedAt: string;
  sourceEmail?: string | null;
  receipts: Array<Record<string, unknown>>;
  customers: Array<Record<string, unknown>>;
}

interface AllUsersBackupPayload {
  users?: Array<{
    receipts?: unknown;
    customers?: unknown;
  }>;
}

export interface ImportSummary {
  importedReceipts: number;
  skippedReceipts: number;
  importedCustomers: number;
  skippedCustomers: number;
}

const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MB
const BATCH_CHUNK_SIZE = 400;
const VALID_RECEIPT_TYPES = new Set(['services', 'electricity', 'document']);

function safeString(value: unknown, maxLen: number, allowNumber = false): string | undefined {
  if (allowNumber && typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLen);
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function receiptFingerprint(data: {
  receiptNumber: number;
  date: string;
  type?: string;
  receivedFrom?: string;
  documentTo?: string;
  subject?: string;
  amountDinar?: string;
  amountDollar?: string;
}): string {
  return [
    data.receiptNumber,
    data.date || '',
    data.type || 'services',
    (data.receivedFrom || '').trim().toLowerCase(),
    (data.documentTo || '').trim().toLowerCase(),
    (data.subject || '').trim().toLowerCase(),
    (data.amountDinar || '').trim(),
    (data.amountDollar || '').trim(),
  ].join('|');
}

function extractRecords(parsed: unknown): {
  rawReceipts: unknown[];
  rawCustomers: unknown[];
} {
  if (Array.isArray(parsed)) {
    return { rawReceipts: parsed, rawCustomers: [] };
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('ناوەڕۆکی فایلەکە دروست نییە.');
  }

  const obj = parsed as Partial<BackupPayload> & AllUsersBackupPayload;
  const rawReceipts: unknown[] = [];
  const rawCustomers: unknown[] = [];

  if (Array.isArray(obj.receipts)) {
    rawReceipts.push(...obj.receipts);
  }
  if (Array.isArray(obj.customers)) {
    rawCustomers.push(...obj.customers);
  }

  // Also support multi-user backup files downloaded from the Admin panel
  if (Array.isArray(obj.users)) {
    for (const entry of obj.users) {
      if (!entry || typeof entry !== 'object') continue;
      if (Array.isArray(entry.receipts)) {
        rawReceipts.push(...entry.receipts);
      }
      if (Array.isArray(entry.customers)) {
        rawCustomers.push(...entry.customers);
      }
    }
  }

  return { rawReceipts, rawCustomers };
}

export function exportBackupFile(receipts: Receipt[], customers: Customer[]) {
  const payload: BackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    sourceEmail: auth.currentUser?.email || null,
    receipts: receipts.map((r) => ({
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
    })),
    customers: customers.map((c) => ({
      name: c.name,
      ...(c.building !== undefined ? { building: c.building } : {}),
      ...(c.apartmentNumber !== undefined ? { apartmentNumber: c.apartmentNumber } : {}),
      ...(c.phone !== undefined ? { phone: c.phone } : {}),
      ...(c.notes !== undefined ? { notes: c.notes } : {}),
    })),
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const dateStamp = new Date().toISOString().split('T')[0];
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `fria-backup-${dateStamp}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export async function importBackupFile(file: File): Promise<ImportSummary> {
  if (!auth.currentUser) {
    throw new Error('تکایە سەرەتا بچۆ ژوورەوە.');
  }
  if (file.size > MAX_IMPORT_BYTES) {
    throw new Error('قەبارەی فایلەکە زۆر گەورەیە.');
  }

  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('فایلەکە دروست نییە (JSON نییە).');
  }

  const { rawReceipts, rawCustomers } = extractRecords(parsed);

  if (rawReceipts.length === 0 && rawCustomers.length === 0) {
    throw new Error('هیچ وەسڵ یان کڕیارێک لە ناو فایلەکەدا نییە.');
  }

  const userId = auth.currentUser.uid;
  const receiptsPath = `users/${userId}/receipts`;
  const customersPath = `users/${userId}/customers`;
  const counterRef = doc(db, `users/${userId}/counters/receiptCounter`);

  try {
    const [existingReceiptsSnap, existingCustomersSnap, counterSnap] = await Promise.all([
      getDocs(collection(db, receiptsPath)),
      getDocs(collection(db, customersPath)),
      getDoc(counterRef),
    ]);

    const existingFingerprints = new Set<string>();
    const existingCounterNum = counterSnap.exists()
      ? Number(counterSnap.data().lastReceiptNumber) || 0
      : 0;
    let highestNumber = existingCounterNum;

    existingReceiptsSnap.docs.forEach((docSnap) => {
      const d = docSnap.data();
      const num = typeof d.receiptNumber === 'number' ? d.receiptNumber : 0;
      if (num > highestNumber) highestNumber = num;
      existingFingerprints.add(
        receiptFingerprint({
          receiptNumber: num,
          date: typeof d.date === 'string' ? d.date : '',
          type: typeof d.type === 'string' ? d.type : undefined,
          receivedFrom: typeof d.receivedFrom === 'string' ? d.receivedFrom : undefined,
          documentTo: typeof d.documentTo === 'string' ? d.documentTo : undefined,
          subject: typeof d.subject === 'string' ? d.subject : undefined,
          amountDinar: typeof d.amountDinar === 'string' ? d.amountDinar : undefined,
          amountDollar: typeof d.amountDollar === 'string' ? d.amountDollar : undefined,
        })
      );
    });

    const existingCustomerNames = new Set<string>();
    existingCustomersSnap.docs.forEach((docSnap) => {
      const name = docSnap.data().name;
      if (typeof name === 'string') {
        existingCustomerNames.add(name.trim().toLowerCase());
      }
    });

    const docsToWrite: Array<{ path: string; data: Record<string, unknown> }> = [];
    let importedCustomers = 0;
    let skippedCustomers = 0;
    let importedReceipts = 0;
    let skippedReceipts = 0;

    for (const item of rawCustomers) {
      if (!item || typeof item !== 'object') {
        skippedCustomers++;
        continue;
      }
      const c = item as Record<string, unknown>;
      const name = safeString(c.name, 200);
      if (!name) {
        skippedCustomers++;
        continue;
      }
      const normalized = name.toLowerCase();
      if (existingCustomerNames.has(normalized)) {
        skippedCustomers++;
        continue;
      }
      existingCustomerNames.add(normalized);

      const building = safeString(c.building, 200);
      const apartmentNumber = safeString(c.apartmentNumber, 100, true);
      const phone = safeString(c.phone, 50, true);
      const notes = safeString(c.notes, 500);

      docsToWrite.push({
        path: customersPath,
        data: {
          userId,
          name,
          createdAt: serverTimestamp(),
          ...(building ? { building } : {}),
          ...(apartmentNumber ? { apartmentNumber } : {}),
          ...(phone ? { phone } : {}),
          ...(notes ? { notes } : {}),
        },
      });
      importedCustomers++;
    }

    let maxImportedNumber = highestNumber;

    for (const item of rawReceipts) {
      if (!item || typeof item !== 'object') {
        skippedReceipts++;
        continue;
      }
      const r = item as Record<string, unknown>;
      const date = safeString(r.date, 50);
      if (!date) {
        skippedReceipts++;
        continue;
      }

      const rawNum = Number(r.receiptNumber);
      const receiptNumber =
        Number.isFinite(rawNum) && rawNum >= 0 ? Math.floor(rawNum) : maxImportedNumber + 1;

      const type =
        typeof r.type === 'string' && VALID_RECEIPT_TYPES.has(r.type) ? r.type : undefined;
      const amountDinar = safeString(r.amountDinar, 100, true);
      const amountDollar = safeString(r.amountDollar, 100, true);
      const building = safeString(r.building, 200);
      const apartmentNumber = safeString(r.apartmentNumber, 100, true);
      const receivedFrom = safeString(r.receivedFrom, 300);
      const amountText = safeString(r.amountText, 200);
      const forMonth = safeString(r.forMonth, 100);
      const documentTo = safeString(r.documentTo, 300);
      const subject = safeString(r.subject, 300);
      const content = safeString(r.content, 10000);
      const contentFontSize = safeString(r.contentFontSize, 20);
      const contentAlign = safeString(r.contentAlign, 20);
      const subjectFontSize = safeString(r.subjectFontSize, 20);

      const fp = receiptFingerprint({
        receiptNumber,
        date,
        type,
        receivedFrom,
        documentTo,
        subject,
        amountDinar,
        amountDollar,
      });

      if (existingFingerprints.has(fp)) {
        skippedReceipts++;
        continue;
      }
      existingFingerprints.add(fp);

      if (receiptNumber > maxImportedNumber) {
        maxImportedNumber = receiptNumber;
      }

      docsToWrite.push({
        path: receiptsPath,
        data: {
          userId,
          receiptNumber,
          date,
          createdAt: serverTimestamp(),
          ...(type ? { type } : {}),
          ...(amountDinar ? { amountDinar } : {}),
          ...(amountDollar ? { amountDollar } : {}),
          ...(building ? { building } : {}),
          ...(apartmentNumber ? { apartmentNumber } : {}),
          ...(receivedFrom ? { receivedFrom } : {}),
          ...(amountText ? { amountText } : {}),
          ...(forMonth ? { forMonth } : {}),
          ...(documentTo ? { documentTo } : {}),
          ...(subject ? { subject } : {}),
          ...(content ? { content } : {}),
          ...(contentFontSize ? { contentFontSize } : {}),
          ...(typeof r.contentIsBold === 'boolean' ? { contentIsBold: r.contentIsBold } : {}),
          ...(contentAlign ? { contentAlign } : {}),
          ...(subjectFontSize ? { subjectFontSize } : {}),
          ...(typeof r.subjectIsBold === 'boolean' ? { subjectIsBold: r.subjectIsBold } : {}),
        },
      });
      importedReceipts++;

      // Auto-register customer from imported receipt just like normal createReceipt()
      if (receivedFrom) {
        const customerName = receivedFrom.slice(0, 200);
        const normalizedCustomer = customerName.toLowerCase();
        if (!existingCustomerNames.has(normalizedCustomer)) {
          existingCustomerNames.add(normalizedCustomer);
          docsToWrite.push({
            path: customersPath,
            data: {
              userId,
              name: customerName,
              createdAt: serverTimestamp(),
              ...(building ? { building } : {}),
              ...(apartmentNumber ? { apartmentNumber } : {}),
            },
          });
          importedCustomers++;
        }
      }
    }

    for (let i = 0; i < docsToWrite.length; i += BATCH_CHUNK_SIZE) {
      const batch = writeBatch(db);
      const chunk = docsToWrite.slice(i, i + BATCH_CHUNK_SIZE);
      for (const entry of chunk) {
        const ref = doc(collection(db, entry.path));
        batch.set(ref, entry.data);
      }
      await batch.commit();
    }

    const counterTarget = counterSnap.exists() ? existingCounterNum : -1;
    if (maxImportedNumber > counterTarget) {
      const counterBatch = writeBatch(db);
      if (counterSnap.exists()) {
        counterBatch.update(counterRef, {
          lastReceiptNumber: maxImportedNumber,
          updatedAt: serverTimestamp(),
        });
      } else {
        counterBatch.set(counterRef, {
          userId,
          lastReceiptNumber: maxImportedNumber,
          updatedAt: serverTimestamp(),
        });
      }
      await counterBatch.commit();
    }

    return {
      importedReceipts,
      skippedReceipts,
      importedCustomers,
      skippedCustomers,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, receiptsPath);
    throw error;
  }
}
