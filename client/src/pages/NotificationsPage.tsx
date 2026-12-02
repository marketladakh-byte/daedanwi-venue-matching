import { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface NotificationItem {
  id: number;
  bookingId: number | null;
  eventType: string;
  channel: string;
  title: string;
  body: string;
  deliveryStatus: string;
  isRead: boolean;
  createdAt: string;
}

export function NotificationsPage() {
  const { refreshNotifications } = useAuth();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: NotificationItem[]; unreadCount: number }>(
        '/api/notifications?limit=100',
      );
      setItems(res.items ?? []);
      setUnreadCount(res.unreadCount ?? 0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleMarkRead = async (id: number) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    await load();
    await refreshNotifications();
  };

  const handleReadAll = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    await load();
    await refreshNotifications();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 flex items-center gap-2">
            <Bell className="h-6 w-6 text-indigo-600" />
            멀티채널 알림 센터
          </h1>
          <p className="text-sm text-slate-600">
            미읽음 알림 <strong>{unreadCount}</strong>건 (IN_APP · PUSH · EMAIL · ALIMTALK/SMS 발송 로그)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleReadAll()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700"
        >
          <CheckCheck className="h-4 w-4" />
          전체 읽음 처리
        </button>
      </div>

      {loading ? (
        <div className="h-40 rounded-2xl bg-slate-200 animate-pulse" />
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          수신된 알림이 없습니다.
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((n) => (
            <div
              key={n.id}
              className={`rounded-xl border p-4 flex flex-wrap items-start justify-between gap-3 ${
                n.isRead
                  ? 'border-slate-200 bg-white text-slate-600'
                  : 'border-indigo-200 bg-indigo-50/50 text-slate-900'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-white">
                    {n.channel}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    {n.deliveryStatus}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {new Date(n.createdAt).toLocaleString('ko-KR')}
                  </span>
                </div>
                <div className="text-sm font-bold">{n.title}</div>
                <div className="text-xs">{n.body}</div>
              </div>

              {!n.isRead && (
                <button
                  type="button"
                  onClick={() => void handleMarkRead(n.id)}
                  className="rounded-lg border border-indigo-300 bg-white px-3 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 shrink-0"
                >
                  읽음 처리
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
