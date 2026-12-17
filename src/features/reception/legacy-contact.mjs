// Read-only compatibility for older account phone formatting. New booking and
// arrival commands still require canonical E.164 through the shared schema.
export function legacyPhone(value) {
  const mapped = value
    .normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, (digit) => {
      const code = digit.codePointAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    })
    .replace(/[\s()\-\u2010-\u2015]/g, "");
  return /^\+[1-9][0-9]{6,14}$/.test(mapped) ? mapped : null;
}
