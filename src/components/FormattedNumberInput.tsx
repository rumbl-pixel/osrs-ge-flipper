'use client';

import { useEffect, useState, type InputHTMLAttributes } from 'react';
import {
  formatNumberWithCommas,
  MAX_SAFE_INPUT_NUMBER,
  processNumericInputChange,
  type NumericInputOptions,
} from '@/lib/number-input';

export interface FormattedNumberInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'>,
    NumericInputOptions {
  /** Unformatted numeric string from parent state (e.g. "1000000" or "") */
  value: string;
  /** Called with the clean unformatted numeric string (e.g. "1000000" or "") */
  onValueChange: (numericString: string) => void;
}

/**
 * Numeric input that formats numbers with thousands commas and auto-expands
 * OSRS shorthand suffixes (k, m, b, t — e.g. "1m" -> "1,000,000", "2.5k" -> "2,500").
 */
export function FormattedNumberInput({
  value,
  onValueChange,
  allowDecimal = false,
  allowNegative = false,
  onBlur,
  ...rest
}: FormattedNumberInputProps) {
  const [display, setDisplay] = useState(() =>
    formatNumberWithCommas(value, { allowDecimal, allowNegative })
  );

  // Sync display when parent value changes externally (e.g. preset buttons, "Use live")
  useEffect(() => {
    const currentClean = display.replace(/,/g, '');
    const normalizedCurrent = currentClean.endsWith('.')
      ? currentClean.slice(0, -1)
      : currentClean;
    if (normalizedCurrent !== value) {
      setDisplay(formatNumberWithCommas(value, { allowDecimal, allowNegative }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, allowDecimal, allowNegative]);

  return (
    <input
      {...rest}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      autoComplete="off"
      value={display}
      onChange={(e) => {
        const next = processNumericInputChange(e.target.value, {
          allowDecimal,
          allowNegative,
        });
        setDisplay(next.display);
        onValueChange(next.rawNumeric);
      }}
      onBlur={(e) => {
        if (value) {
          const parsed = Number(value);
          if (Number.isFinite(parsed) && Math.abs(parsed) <= MAX_SAFE_INPUT_NUMBER) {
            const normalized = allowDecimal ? String(parsed) : String(Math.round(parsed));
            setDisplay(formatNumberWithCommas(normalized, { allowDecimal, allowNegative }));
            if (normalized !== value) {
              onValueChange(normalized);
            }
          } else {
            setDisplay('');
            onValueChange('');
          }
        } else {
          setDisplay('');
        }
        onBlur?.(e);
      }}
    />
  );
}
