'use strict';

const nodemailer = require('nodemailer');
const env = require('../config/env');
const logger = require('../utils/logger');

let transport;

function getTransport() {
  transport ??= nodemailer.createTransport({
    host: env.MAIL_HOST,
    port: env.MAIL_PORT,
    secure: env.MAIL_SECURE,
    auth: env.MAIL_USER ? { user: env.MAIL_USER, pass: env.MAIL_PASSWORD } : undefined,
  });
  return transport;
}

/** Allows tests to inject a fake transport. */
function setTransport(t) {
  transport = t;
}

async function send({ to, subject, html, text }) {
  const info = await getTransport().sendMail({ from: env.MAIL_FROM, to, subject, html, text });
  logger.info({ messageId: info.messageId, subject }, 'Email sent');
  return info;
}

module.exports = { send, setTransport, getTransport };
