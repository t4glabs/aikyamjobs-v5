#!/usr/bin/env node
'use strict';

/**
 * Sends one test message to the Auto Assist staff Telegram group, to check
 * TELEGRAM_BOT_TOKEN + TELEGRAM_STAFF_CHAT_ID after deploy. Does not start
 * Strapi or the bot's polling, so it is safe to run next to the live server.
 *
 *   cd aikyamjobs-backend && node scripts/assist-telegram-test.js
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Api } = require('grammy');

const token = process.env.TELEGRAM_BOT_TOKEN;
const chatId = process.env.TELEGRAM_STAFF_CHAT_ID;

if (!token || !chatId) {
  console.error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_STAFF_CHAT_ID in .env first (a group id is negative, e.g. -4349114001).');
  process.exit(1);
}

new Api(token)
  .sendMessage(chatId, '✅ Auto Assist can post to this group. (test message from scripts/assist-telegram-test.js)')
  .then(() => console.log(`Sent to ${chatId}.`))
  .catch((err) => {
    console.error(`Failed: ${err.description || err.message}`);
    console.error('Check the bot is a member of the group and the chat id (with its minus sign) is right.');
    process.exit(1);
  });
