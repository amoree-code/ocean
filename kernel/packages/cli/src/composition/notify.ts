import {
  type Notification,
  type NotifyResult,
  notify,
} from "@ocean/core/domain/notify/notify.js";
import { readNotifyConfig } from "../infrastructure/notify/config.js";
import { notifySender } from "../infrastructure/notify/senders.js";

/** The notify port bound to this platform's adapter and the owner's quiet hours. */
export async function defaultNotify(
  notification: Notification,
): Promise<NotifyResult> {
  return notify(notification, {
    send: notifySender(),
    config: await readNotifyConfig(),
  });
}
