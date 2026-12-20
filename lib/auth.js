'use strict';
const crypto = require('node:crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(pin), salt, 32, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${dk.toString('hex')}`;
}

function verifyPin(pin, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt, expect;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expect = Buffer.from(parts[2], 'hex');
  } catch {
    return false;
  }
  if (!salt.length || !expect.length) return false;
  let dk;
  try {
    dk = crypto.scryptSync(String(pin), salt, expect.length, SCRYPT);
  } catch {
    return false;
  }
  return dk.length === expect.length && crypto.timingSafeEqual(dk, expect);
}

function newToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** 顾客会员 token：只出现在二维码和短码里，绝不含手机号。 */
function newMemberToken() {
  return crypto.randomBytes(18).toString('base64url');
}

/** 人工可读的短码：给二维码损坏时店员手输用。 */
function newShortCode() {
  const alphabet = 'ACDEFGHJKLMNPQRTUVWXY34679'; // 去掉容易看错的字符
  const buf = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[buf[i] % alphabet.length];
  return out;
}

module.exports = { hashPin, verifyPin, newToken, newMemberToken, newShortCode };
