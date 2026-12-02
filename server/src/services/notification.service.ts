import type { NotificationChannel } from '@venue/shared';
import type { NotificationChannelAdapter } from '../adapters/notification.js';
import type { DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { forbidden, notFound } from '../middleware/errorHandler.js';

interface NotificationRow {
  id: number;
  user_id: number;
  booking_id: number | null;
  event_type: string;
  channel: NotificationChannel;
  title: string;
  body: string;
  delivery_status: string;
  error_message: string | null;
  is_read: number;
  read_at: string | null;
  sent_at: string;
  created_at: string;
}

export class NotificationService {
  constructor(
    private readonly db: DbInstance,
    private readonly adapter: NotificationChannelAdapter,
  ) {}

  notify(input: {
    userId: number;
    bookingId?: number | null;
    eventType: string;
    title: string;
    body: string;
    channels?: readonly NotificationChannel[];
    simulateAlimtalkFailure?: boolean;
  }): number {
    return this.adapter.dispatch(input);
  }

  listForUser(
    user: AuthenticatedUser,
    opts?: { unreadOnly?: boolean; channel?: string; limit?: number },
  ): {
    items: Array<Record<string, unknown>>;
    unreadCount: number;
  } {
    const where: string[] = ['user_id = ?'];
    const params: unknown[] = [user.id];

    if (opts?.unreadOnly) {
      where.push('is_read = 0');
    }
    if (opts?.channel) {
      where.push('channel = ?');
      params.push(opts.channel);
    }

    const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(
        `SELECT * FROM notifications
         WHERE ${where.join(' AND ')}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit) as NotificationRow[];

    const unreadRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { cnt: number };

    return {
      items: rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        bookingId: r.booking_id,
        eventType: r.event_type,
        channel: r.channel,
        title: r.title,
        body: r.body,
        deliveryStatus: r.delivery_status,
        errorMessage: r.error_message,
        isRead: r.is_read === 1,
        readAt: r.read_at,
        sentAt: r.sent_at,
        createdAt: r.created_at,
      })),
      unreadCount: unreadRow.cnt,
    };
  }

  markRead(notificationId: number, user: AuthenticatedUser): Record<string, unknown> {
    const row = this.db
      .prepare('SELECT * FROM notifications WHERE id = ?')
      .get(notificationId) as NotificationRow | undefined;

    if (!row) {
      throw notFound('알림을 찾을 수 없습니다.', 'NOTIFICATION_NOT_FOUND');
    }
    if (user.role !== 'ADMIN' && row.user_id !== user.id) {
      throw forbidden('본인의 알림만 읽음 처리할 수 있습니다.', 'FORBIDDEN');
    }

    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ?')
      .run(now, notificationId);

    const updated = this.db
      .prepare('SELECT * FROM notifications WHERE id = ?')
      .get(notificationId) as NotificationRow;

    return {
      id: updated.id,
      userId: updated.user_id,
      bookingId: updated.booking_id,
      eventType: updated.event_type,
      channel: updated.channel,
      title: updated.title,
      body: updated.body,
      deliveryStatus: updated.delivery_status,
      isRead: updated.is_read === 1,
      readAt: updated.read_at,
      sentAt: updated.sent_at,
      createdAt: updated.created_at,
    };
  }

  markAllRead(user: AuthenticatedUser): { ok: true; updatedCount: number } {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE user_id = ? AND is_read = 0')
      .run(now, user.id);

    return {
      ok: true,
      updatedCount: res.changes,
    };
  }
}
