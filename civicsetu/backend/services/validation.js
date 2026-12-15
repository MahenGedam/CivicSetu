const FORBIDDEN_NAMES = new Set([
  'citizen',
  'guest',
  'user',
  'unknown',
  'anonymous',
  'null',
  'undefined',
  'n/a',
  'none'
]);

const VALID_ROLES = new Set(['citizen', 'officer', 'senior']);

function sanitizeName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim();
}

function validateRealName(raw) {
  const name = sanitizeName(raw);
  if (!name || name.length < 2 || name.length > 60) {
    return { valid: false, error: 'Please enter your actual full or first name (2–60 characters).' };
  }
  if (FORBIDDEN_NAMES.has(name.toLowerCase())) {
    return { valid: false, error: `Generic placeholder name "${name}" is not allowed. Enter your real name.` };
  }
  return { valid: true, name };
}

function validatePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return { valid: false, error: 'Enter a valid 10-digit Indian mobile number starting with 6–9.' };
  }
  return { valid: true, phone: digits };
}

function validateLoginPayload(body) {
  const role = String((body && body.role) || 'citizen').trim().toLowerCase();
  if (!VALID_ROLES.has(role)) {
    return { valid: false, error: 'Invalid role. Must be citizen, officer, or senior.' };
  }

  const nameCheck = validateRealName(body && body.name);
  if (!nameCheck.valid) return nameCheck;

  if (role === 'citizen') {
    const phoneCheck = validatePhone(body && body.phone);
    if (!phoneCheck.valid) return phoneCheck;
    return {
      valid: true,
      data: {
        name: nameCheck.name,
        role: 'citizen',
        phone: phoneCheck.phone,
        staff_id: null
      }
    };
  }

  const staffId = String((body && (body.staff_id || body.id)) || '').trim().toUpperCase();
  if (!staffId || staffId.length < 3 || staffId.length > 30) {
    return { valid: false, error: 'Valid Officer / Staff ID is required.' };
  }

  return {
    valid: true,
    data: {
      name: nameCheck.name,
      role,
      phone: null,
      staff_id: staffId
    }
  };
}

function formatComplaintId(seqNumber, year = new Date().getFullYear()) {
  const num = Number(seqNumber);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error('Invalid complaint sequence number');
  }
  return `CIV-${year}-${String(num).padStart(6, '0')}`;
}

module.exports = {
  FORBIDDEN_NAMES,
  VALID_ROLES,
  sanitizeName,
  validateRealName,
  validatePhone,
  validateLoginPayload,
  formatComplaintId
};
