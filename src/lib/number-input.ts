const SUFFIX_MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
  t: 1_000_000_000_000,
};

const SHORTHAND_RE = /^\s*(-?)(\d[\d,]*(?:\.\d+)?)\s*([kmbtKMBT])\s*$/;

export interface NumericInputOptions {
  allowDecimal?: boolean;
  allowNegative?: boolean;
}

/**
 * Parses a user-entered numeric string that may contain commas and/or OSRS/finance
 * shorthand suffixes (k, m, b, t — case-insensitive).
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
    return options.allowDecimal ? scaled : Math.round(scaled);
  }

  const cleaned = trimmed.replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  if (cleaned.startsWith('-') && !options.allowNegative) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  return options.allowDecimal ? parsed : Math.round(parsed);
}

/**
 * Formats a numeric string or number with thousands commas while preserving
 * an in-progress decimal point (e.g. "1000." -> "1,000.", "1.5" -> "1.5").
 */
export function formatNumberWithCommas(
  value: string | number,
  options: NumericInputOptions = {}
): string {
  const str = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : value;
  const trimmed = str.trim();
  if (!trimmed) return '';

  const isNeg = options.allowNegative && trimmed.startsWith('-');
  const unsigned = isNeg ? trimmed.slice(1) : trimmed;
  const cleaned = unsigned.replace(/,/g, '');

  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1) {
    const intPart = cleaned.slice(0, dotIdx).replace(/\D/g, '');
    const decPart = cleaned.slice(dotIdx + 1).replace(/\D/g, '');
    const formattedInt = intPart ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '0';
    return `${isNeg ? '-' : ''}${formattedInt}.${decPart}`;
  }

  const digits = cleaned.replace(/\D/g, '');
  if (!digits) return isNeg ? '-' : '';
  const normalizedDigits = digits.replace(/^0+(?=\d)/, '');
  const formatted = normalizedDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${isNeg ? '-' : ''}${formatted}`;
}

/**
 * Processes an onChange event string for a formatted numeric input.
 * - Typing a suffix like "1m", "2.5k", "1.2b" immediately expands and formats it.
 * - Typing digits automatically inserts thousands commas.
 * - Typing "1." or "1.5" preserves the decimal so the user can follow it with "m" or "k".
 */
export function processNumericInputChange(
  raw: string,
  options: NumericInputOptions = {}
): { display: string; rawNumeric: string } {
  if (!raw.trim()) {
    return { display: '', rawNumeric: '' };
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
  let result = '';
  let seenDot = false;

  for (const ch of stripped) {
    if (ch >= '0' && ch <= '9') {
      result += ch;
    } else if (ch === '.' && !seenDot) {
      // Allow typing a decimal even in integer mode so users can type "1.5m" or "2.5k"
      seenDot = true;
      result += '.';
    }
  }

  if (!result) {
    return { display: isNeg ? '-' : '', rawNumeric: '' };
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
