import { useState, useEffect, useMemo } from 'react';
import type { FormEvent } from 'react';
import {
  ShieldCheck,
  Download,
  RefreshCw,
  Search,
  Users,
  FileText,
  UserCheck,
  Loader2,
  AlertCircle,
  Check,
  Copy,
  X,
} from 'lucide-react';
import {
  fetchAllUsersData,
  fetchUserDataByUid,
  downloadUserJsonBackup,
  downloadAllUsersJsonBackup,
  type AdminUserSummary,
} from '../lib/admin';

export function AdminPanel() {
  const [usersData, setUsersData] = useState<AdminUserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [uidLookup, setUidLookup] = useState('');
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [copiedUid, setCopiedUid] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    loadAll();
  }, []);

  const loadAll = async () => {
    setLoading(true);
    setNotice(null);
    try {
      const data = await fetchAllUsersData();
      setUsersData(data);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'هەڵەیەک ڕوویدا لە خوێندنەوەی داتاکان.';
      setNotice({
        type: 'error',
        message: msg.startsWith('{')
          ? 'دەسەڵاتی خوێندنەوەی داتای بەکارهێنەران لە Firestore ڕەتکرایەوە. تکایە دڵنیابەرەوە کە بە ئیمێڵی ئەدمین چوویتەتە ژوورەوە.'
          : msg,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleLookupUid = async (e: FormEvent) => {
    e.preventDefault();
    const cleanUid = uidLookup.trim();
    if (!cleanUid) return;

    setNotice(null);
    setIsLookingUp(true);
    try {
      const summary = await fetchUserDataByUid(cleanUid);
      if (summary.receipts.length === 0 && summary.customers.length === 0) {
        setNotice({
          type: 'error',
          message: 'هیچ وەسڵ یان کڕیارێک بۆ ئەم UIDـیە نەدۆزرایەوە.',
        });
        return;
      }
      downloadUserJsonBackup(summary);
      setNotice({
        type: 'success',
        message: `فایلی JSON بۆ (${summary.email || summary.userId}) داگیرا: ${summary.receipts.length} وەسڵ و ${summary.customers.length} کڕیار.`,
      });
      setUidLookup('');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'هەڵەیەک ڕوویدا.';
      setNotice({
        type: 'error',
        message: msg.startsWith('{') ? 'نەتوانرا داتای ئەم UIDـیە بهێنرێتەوە.' : msg,
      });
    } finally {
      setIsLookingUp(false);
    }
  };

  const handleDownloadUser = (summary: AdminUserSummary) => {
    downloadUserJsonBackup(summary);
    setNotice({
      type: 'success',
      message: `فایلی JSON بۆ (${summary.email || summary.userId}) داگیرا. دەتوانیت لە بەشی «تۆمارەکان → گەڕاندنەوە» هاوردەی بکەیت.`,
    });
  };

  const handleDownloadAll = () => {
    if (usersData.length === 0) {
      setNotice({ type: 'error', message: 'هیچ داتایەک نییە بۆ داگرتن.' });
      return;
    }
    downloadAllUsersJsonBackup(usersData);
    setNotice({
      type: 'success',
      message: `باکئەپی تەواوی هەموو بەکارهێنەران (${usersData.length} هەژمار) وەک فایلی JSON داگیرا.`,
    });
  };

  const handleCopyUid = async (uid: string) => {
    try {
      await navigator.clipboard.writeText(uid);
      setCopiedUid(uid);
      setTimeout(() => setCopiedUid(null), 1500);
    } catch {
      // Clipboard API may be blocked in restricted iframes
    }
  };

  const totals = useMemo(() => {
    let receipts = 0;
    let customers = 0;
    usersData.forEach((u) => {
      receipts += u.receipts.length;
      customers += u.customers.length;
    });
    return { users: usersData.length, receipts, customers };
  }, [usersData]);

  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return usersData;
    return usersData.filter(
      (u) =>
        u.userId.toLowerCase().includes(term) ||
        (u.email?.toLowerCase() || '').includes(term) ||
        (u.displayName?.toLowerCase() || '').includes(term)
    );
  }, [usersData, searchTerm]);

  return (
    <div className="flex-1 bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 flex flex-col min-h-0 gap-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 pb-5 border-b border-slate-100 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-xl font-black text-slate-900">پانێڵی ئەدمین و باکئەپ</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              دابەزاندنی داتای بەکارهێنەران وەک فایلی JSON (تەنها بۆ ئەدمین)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-colors text-xs sm:text-sm disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>نوێکردنەوە</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadAll}
            disabled={loading || usersData.length === 0}
            className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-2 rounded-xl shadow-xs flex items-center gap-2 transition-colors text-xs sm:text-sm disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>داگرتنی هەمووان (JSON)</span>
          </button>
        </div>
      </div>

      {/* Inline Notice */}
      {notice && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-between gap-3 shrink-0 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <Check className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-60 hover:opacity-100 transition-opacity"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Summary Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 shrink-0">
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-900/10 text-slate-800 flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-500">کۆی بەکارهێنەران</div>
            <div className="text-2xl font-black text-slate-900">{totals.users}</div>
          </div>
        </div>
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-red-100 text-red-700 flex items-center justify-center">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-500">کۆی وەسڵەکان</div>
            <div className="text-2xl font-black text-slate-900">{totals.receipts}</div>
          </div>
        </div>
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
            <UserCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-500">کۆی کڕیارەکان</div>
            <div className="text-2xl font-black text-slate-900">{totals.customers}</div>
          </div>
        </div>
      </div>

      {/* Controls: Search + Direct UID Download */}
      <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between shrink-0">
        <div className="relative flex-1 max-w-sm">
          <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
            <Search className="h-4 w-4 text-slate-400" />
          </div>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="گەڕان بەپێی ئیمێڵ، ناو، یان UID..."
            className="block w-full pl-3 pr-9 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
        </div>

        <form onSubmit={handleLookupUid} className="flex items-center gap-2 w-full lg:w-auto">
          <input
            type="text"
            dir="ltr"
            value={uidLookup}
            onChange={(e) => setUidLookup(e.target.value)}
            placeholder="UID دابنێ بۆ داگرتنی ڕاستەوخۆ..."
            className="flex-1 lg:w-72 px-3 py-2 border border-slate-200 rounded-lg text-xs sm:text-sm font-mono bg-slate-50 placeholder-slate-400 text-left focus:outline-none focus:ring-2 focus:ring-slate-900/15"
          />
          <button
            type="submit"
            disabled={isLookingUp || !uidLookup.trim()}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3.5 py-2 rounded-lg text-xs sm:text-sm flex items-center gap-1.5 transition-colors disabled:opacity-50 shrink-0"
          >
            {isLookingUp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            <span>داگرتن بە UID</span>
          </button>
        </form>
      </div>

      {/* Users Table */}
      {loading ? (
        <div className="flex justify-center items-center py-16 flex-1">
          <Loader2 className="w-8 h-8 animate-spin text-slate-800" />
        </div>
      ) : (
        <div className="overflow-auto flex-1 rounded-xl border border-slate-100">
          <table className="min-w-full text-sm text-right">
            <thead className="bg-slate-50 text-slate-500 font-bold sticky top-0 border-b border-slate-200 z-10">
              <tr>
                <th scope="col" className="px-5 py-3.5">ئیمێڵ / ناو</th>
                <th scope="col" className="px-5 py-3.5">User UID</th>
                <th scope="col" className="px-5 py-3.5">وەسڵەکان</th>
                <th scope="col" className="px-5 py-3.5">کڕیارەکان</th>
                <th scope="col" className="px-5 py-3.5 text-center">دابەزاندن</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                    هیچ بەکارهێنەرێک نەدۆزرایەوە
                  </td>
                </tr>
              ) : (
                filteredUsers.map((entry) => (
                  <tr key={entry.userId} className="hover:bg-slate-50 transition-colors">
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <div className="flex flex-col">
                        <span className="font-bold text-slate-900" dir="ltr">
                          {entry.email || 'ئیمێڵ تۆمار نەکراوە (هەژماری کۆن)'}
                        </span>
                        {entry.displayName && (
                          <span className="text-xs text-slate-500">{entry.displayName}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5" dir="ltr">
                        <code className="text-xs font-mono bg-slate-100 text-slate-700 px-2 py-1 rounded">
                          {entry.userId}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyUid(entry.userId)}
                          className="p-1 text-slate-400 hover:text-slate-700 rounded transition-colors"
                          title="کۆپیکردنی UID"
                        >
                          {copiedUid === entry.userId ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap font-bold text-red-700">
                      {entry.receipts.length} وەسڵ
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap font-bold text-emerald-700">
                      {entry.customers.length} کڕیار
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-center">
                      <button
                        type="button"
                        onClick={() => handleDownloadUser(entry)}
                        disabled={entry.receipts.length === 0 && entry.customers.length === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white transition-colors disabled:opacity-40"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>داگرتنی JSON</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Helpful tip */}
      <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 leading-relaxed shrink-0">
        بۆ هەر هەژمارێکی کۆن کە هێشتا ناوی ئیمێڵەکەی تۆمار نەکراوە، دەتوانیت بەپێی <b>UID</b> یان ژمارەی وەسڵەکان بیناسیتەوە و فایلی JSONـەکەی دابگریت. پاشان بۆ گواستنەوەی بۆ هەژمارەکەی خۆت، بچۆ بەشی <b>تۆمارەکان → گەڕاندنەوە</b> و فایلەکە هەڵبژێرە.
      </p>
    </div>
  );
}
