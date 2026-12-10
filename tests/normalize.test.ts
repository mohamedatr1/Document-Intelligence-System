import { describe, expect, it } from "vitest";
import { normalizeCurrencyValue, normalizeStringValue, parseAmount, parseDateValue } from "@/lib/extraction/normalize";

describe("amount normalization", () => {
  it("parses US-formatted amounts", () => {
    expect(parseAmount("1,250.00").value).toBe(1250);
    expect(parseAmount("$1,250").value).toBe(1250);
    expect(parseAmount("0.5").value).toBe(0.5);
    expect(parseAmount(42).value).toBe(42);
  });

  it("parses European-formatted amounts", () => {
    expect(parseAmount("1.250,00").value).toBe(1250);
    expect(parseAmount("2.875,50 EUR").value).toBe(2875.5);
  });

  it("parses space-grouped and negative amounts", () => {
    expect(parseAmount("48 000,00").value).toBe(48000);
    expect(parseAmount("(120.00)").value).toBe(-120);
    expect(parseAmount("-45.10").value).toBe(-45.1);
  });

  it("flags ambiguous thousands separators instead of guessing", () => {
    const parsed = parseAmount("1.250");
    expect(parsed.value).toBe(1250);
    expect(parsed.ambiguous).toBe(true);
  });

  it("rejects non-numeric text", () => {
    expect(parseAmount("Total due").value).toBeNull();
    expect(parseAmount("").value).toBeNull();
  });
});

describe("date normalization", () => {
  it("normalises unambiguous dates", () => {
    expect(parseDateValue("2026-03-14").value).toBe("2026-03-14");
    expect(parseDateValue("14.03.2026").value).toBe("2026-03-14");
    expect(parseDateValue("14 March 2026").value).toBe("2026-03-14");
    expect(parseDateValue("March 14, 2026").value).toBe("2026-03-14");
    expect(parseDateValue("14. März 2026").value).toBe("2026-03-14");
    expect(parseDateValue("31/12/2026").value).toBe("2026-12-31");
  });

  it("refuses to guess ambiguous slash dates", () => {
    const parsed = parseDateValue("03/04/2026");
    expect(parsed.value).toBeNull();
    expect(parsed.ambiguous).toBe(true);
  });

  it("rejects impossible calendar dates", () => {
    expect(parseDateValue("2026-02-31").value).toBeNull();
  });
});

describe("currency and text normalization", () => {
  it("maps symbols and names to ISO codes", () => {
    expect(normalizeCurrencyValue("€").value).toBe("EUR");
    expect(normalizeCurrencyValue("euros").value).toBe("EUR");
    expect(normalizeCurrencyValue("usd").value).toBe("USD");
    expect(normalizeCurrencyValue("dollars").value).toBe("USD");
    expect(normalizeCurrencyValue("bananas").value).toBeNull();
  });

  it("collapses whitespace without losing content", () => {
    expect(normalizeStringValue("  Acme   Supplies ").value).toBe("Acme Supplies");
    expect(normalizeStringValue(1250).value).toBe("1250");
  });
});
