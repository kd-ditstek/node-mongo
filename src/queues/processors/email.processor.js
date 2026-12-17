'use strict';

const { Notification, User } = require('../../database/models');
const { renderTemplate } = require('../../modules/notifications/notification.templates');
const mailer = require('../../services/mailer');

/**
 * Sends the email for a notification. Sensitive templates (verification / reset links) receive
 * their data via the job payload only; others re-render from the stored, redacted data.
 */
module.exports = async function emailProcessor(job) {
  const notification = await Notification.findById(job.data.notificationId);
  if (!notification) return { skipped: 'missing' };
  if (notification.status === 'sent') return { skipped: 'already_sent' };
  const user = await User.findById(notification.user).setOptions({ withDeleted: true }).select('email').lean();
  if (!user) {
    await Notification.updateOne({ _id: notification._id }, { $set: { status: 'skipped', error: 'User not found' } });
    return { skipped: 'no_user' };
  }

  const rendered = renderTemplate(notification.template, job.data.data ?? notification.data ?? {});
  const attempt = job.attemptsMade + 1;
  try {
    const info = await mailer.send({
      to: user.email,
      subject: rendered.title,
      text: rendered.text,
      html: rendered.html,
    });
    await Notification.updateOne(
      { _id: notification._id },
      { $set: { status: 'sent', sentAt: new Date(), attempts: attempt, error: null } },
    );
    return { messageId: info.messageId };
  } catch (err) {
    const final = attempt >= (job.opts.attempts || 1);
    await Notification.updateOne(
      { _id: notification._id },
      { $set: { status: final ? 'failed' : 'pending', attempts: attempt, error: String(err.message).slice(0, 500) } },
    );
    throw err;
  }
};
