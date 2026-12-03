const SUFFIX_MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
  t: 1_000_000_000_000,
};

export const MAX_SAFE_INPUT_NUMBER = Number.MAX_SAFE_INTEGER;
const MAX_SAFE_INT_DIGITS = 15; // 999,999,999,999,999 < MAX_SAFE_INTEGER and never emits scientific notation

const SHORTHAND_RE = /^\s*(-?)(\d[\d,]*(?:\.\d+)?)\s*([kmbtKMBT])\s*$/;
const SCIENTIFIC_RE = /^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/;

export interface NumericInputOptions {
  allowDecimal?: boolean;
  allowNegative?: boolean;
}

/**
 * Parses a user-entered numeric string that may contain commas and/or OSRS/finance
 * shorthand suffixes (k, m, b, t — case-insensitive).
 * Rejects overflow (> MAX_SAFE_INTEGER), Infinity, NaN, and disallowed negatives.
 *
 * Examples:
 * - "1m" -> 1000000
 * - "2.5k" -> 2500
 * - "1.25b" -> 1250000000
 * - "1,500,000" -> 1500000
 */
export function parseShorthandNumber(
  raw: string,
  options: NumericInputOptions = {}
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const shorthandMatch = trimmed.match(SHORTHAND_RE);
  if (shorthandMatch) {
    const [, sign, numPart, suffix] = shorthandMatch;
    if (sign === '-' && !options.allowNegative) return null;
    const base = Number(numPart.replace(/,/g, ''));
    if (!Number.isFinite(base)) return null;
    const mult = SUFFIX_MULTIPLIERS[suffix.toLowerCase()];
    const scaled = (sign === '-' ? -base : base) * mult;
    if (!Number.isFinite(scaled)) return null;
    const result = options.allowDecimal ? scaled : Math.round(scaled);
    if (!Number.isFinite(result) || Math.abs(result) > MAX_SAFE_INPUT_NUMBER) return null;
    return result;
  }

  const cleaned = trimmed.replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  if (cleaned.startsWith('-') && !options.allowNegative) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  const result = options.allowDecimal ? parsed : Math.round(parsed);
  if (!Number.isFinite(result) || Math.abs(result) > MAX_SAFE_INPUT_NUMBER) return null;
  return result;
}

/**
 * Formats a numeric string or number with thousands commas while preserving
 * an in-progress decimal point (e.g. "1000." -> "1,000.", "1.5" -> "1.5").
 * Safely rejects Infinity, NaN, and scientific-notation overflow strings.
 */
export function formatNumberWithCommas(
  value: string | number,
  options: NumericInputOptions = {}
): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Math.abs(value) > MAX_SAFE_INPUT_NUMBER) return '';
  }

  const str = typeof value === 'number' ? String(value) : value;
  const trimmed = str.trim();
  if (!trimmed) return '';

  // Never let scientific notation ("1e+21") be mangled into digits ("121")
  if (SCIENTIFIC_RE.test(trimmed)) {
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || Math.abs(parsed) > MAX_SAFE_INPUT_NUMBER) return '';
    return formatNumberWithCommas(String(options.allowDecimal ? parsed : Math.round(parsed)), options);
  }

  const isNeg = Boolean(options.allowNegative && trimmed.startsWith('-'));
  const unsigned = isNeg ? trimmed.slice(1) : trimmed;
  const cleaned = unsigned.replace(/,/g, '');

  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1) {
    const intPart = cleaned.slice(0, dotIdx).replace(/\D/g, '').slice(0, MAX_SAFE_INT_DIGITS);
    const decPart = cleaned.slice(dotIdx + 1).replace(/\D/g, '');
    const normalizedInt = intPart.replace(/^0+(?=\d)/, '');
    const formattedInt = normalizedInt
      ? normalizedInt.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      : '0';
    return `${isNeg ? '-' : ''}${formattedInt}.${decPart}`;
  }

  const digits = cleaned.replace(/\D/g, '');
  if (!digits) return isNeg ? '-' : '';
  const normalizedDigits = digits.replace(/^0+(?=\d)/, '').slice(0, MAX_SAFE_INT_DIGITS);
  const formatted = normalizedDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${isNeg ? '-' : ''}${formatted}`;
}

/**
 * Processes an onChange event string for a formatted numeric input.
 * - Typing a suffix like "1m", "2.5k", "1.2b" immediately expands and formats it
 *   provided the expanded result stays within MAX_SAFE_INPUT_NUMBER.
 * - Typing digits automatically inserts thousands commas and caps integer digits
 *   so values never overflow into Infinity or scientific notation ("1e+21").
 * - Typing "1." or "1.5" preserves the decimal so the user can follow it with "m" or "k".
 */
export function processNumericInputChange(
  raw: string,
  options: NumericInputOptions = {}
): { display: string; rawNumeric: string } {
  if (!raw.trim()) {
    return { display: '', rawNumeric: '' };
  }

  // Reject raw scientific-notation or Infinity paste cleanly
  if (SCIENTIFIC_RE.test(raw.trim()) || /infinity|nan/i.test(raw)) {
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || Math.abs(parsed) > MAX_SAFE_INPUT_NUMBER) {
      return { display: '', rawNumeric: '' };
    }
    if (parsed < 0 && !options.allowNegative) {
      return { display: '', rawNumeric: '' };
    }
    const safeVal = options.allowDecimal ? parsed : Math.round(parsed);
    const rawNumeric = String(safeVal);
    return {
      display: formatNumberWithCommas(rawNumeric, options),
      rawNumeric,
    };
  }

  // Check for shorthand suffix (e.g. "1m", "2.5k", "1.2b", "500K")
  const shorthandMatch = raw.match(SHORTHAND_RE);
  if (shorthandMatch) {
    const expanded = parseShorthandNumber(raw, options);
    if (expanded !== null) {
      const rawNumeric = String(expanded);
      return {
        display: formatNumberWithCommas(rawNumeric, options),
        rawNumeric,
      };
    }
  }

  // Strip commas and keep only digits, optional leading '-', and at most one '.'
  const isNeg = Boolean(options.allowNegative && raw.trimStart().startsWith('-'));
  const stripped = raw.replace(/,/g, '');
  let intDigits = '';
  let decDigits = '';
  let seenDot = false;

  for (const ch of stripped) {
    if (ch >= '0' && ch <= '9') {
      if (seenDot) {
        decDigits += ch;
      } else if (intDigits.length < MAX_SAFE_INT_DIGITS) {
        intDigits += ch;
      }
    } else if (ch === '.' && !seenDot) {
      // Allow typing a decimal even in integer mode so users can type "1.5m" or "2.5k"
      seenDot = true;
    }
  }

  if (!intDigits && !seenDot) {
    return { display: isNeg ? '-' : '', rawNumeric: '' };
  }

  const normalizedInt = intDigits.replace(/^0+(?=\d)/, '');
  const result = seenDot ? `${normalizedInt}.${decDigits}` : normalizedInt;

  if (!result || result === '.') {
    return { display: isNeg ? '-' : seenDot ? '0.' : '', rawNumeric: '' };
  }

  const signed = `${isNeg ? '-' : ''}${result}`;
  const display = formatNumberWithCommas(signed, options);

  // If ends with '.', strip the trailing dot for the numeric value sent to parent state
  const numericForParent = signed.endsWith('.') ? signed.slice(0, -1) : signed;
  return {
    display,
    rawNumeric: numericForParent === '-' ? '' : numericForParent,
  };
}
