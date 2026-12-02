import type { NotificationChannel } from '@venue/shared';
import type { DbInstance } from '../db/connection.js';

export interface NotificationDispatchPayload {
  userId: number;
  bookingId?: number | null;
  eventType: string;
  title: string;
  body: string;
  channels?: readonly NotificationChannel[];
  simulateAlimtalkFailure?: boolean;
}

export interface NotificationChannelAdapter {
  dispatch(payload: NotificationDispatchPayload): number;
}

const DEFAULT_CHANNELS: readonly NotificationChannel[] = ['IN_APP', 'PUSH', 'EMAIL', 'ALIMTALK'];

export class MultiChannelNotificationAdapter implements NotificationChannelAdapter {
  constructor(private readonly db: DbInstance) {}

  /**
   * Dispatches across IN_APP, PUSH, EMAIL, ALIMTALK (with automatic SMS fallback).
   * Never throws into core booking transactions.
   */
  dispatch(payload: NotificationDispatchPayload): number {
    const channels = payload.channels ?? DEFAULT_CHANNELS;
    let sentCount = 0;

    try {
      const insert = this.db.prepare(
        `INSERT INTO notifications (
          user_id, booking_id, event_type, channel, title, body,
          delivery_status, error_message, is_read
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      );

      for (const channel of channels) {
        if (channel === 'ALIMTALK' && payload.simulateAlimtalkFailure) {
          insert.run(
            payload.userId,
            payload.bookingId ?? null,
            payload.eventType,
            'ALIMTALK',
            payload.title,
            payload.body,
            'FAILED',
            'AlimTalk gateway unavailable — falling back to SMS',
          );
          insert.run(
            payload.userId,
            payload.bookingId ?? null,
            payload.eventType,
            'SMS',
            payload.title,
            payload.body,
            'FALLBACK_SENT',
            null,
          );
          sentCount += 1;
          continue;
        }

        insert.run(
          payload.userId,
          payload.bookingId ?? null,
          payload.eventType,
          channel,
          payload.title,
          payload.body,
          'SENT',
          null,
        );
        sentCount += 1;
      }
    } catch (err) {
      // Non-blocking: notification delivery failures must never roll back core booking state
      console.error('[notification-adapter] Non-fatal dispatch error:', err);
    }

    return sentCount;
  }
}
